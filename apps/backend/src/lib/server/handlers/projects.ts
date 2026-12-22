import { and, eq, ne } from 'drizzle-orm';
import { Conflict, Invalid } from 'stack-shared/errors';
import { type PermissionLevel, type ProjectRole, projectRoles } from 'stack-shared/project-roles';
import { initAuth } from '#lib/server/auth.js';
import { projectExists, requireProjectAccess, requireUser } from '#lib/server/auth-context.js';
import { betterAuthSessionHeaders } from '#lib/server/authenticate.js';
import { runInBackground } from '#lib/server/background.js';
import { updateProjectCustomer } from '#lib/server/billing/customers.js';
import { member, organization } from '#lib/server/db/auth.schema.js';
import { withIdempotency } from '#lib/server/idempotency.js';
import { captureServerEvent } from '#lib/server/posthog.js';
import { createOwnedProject, toProjectName } from '#lib/server/project-creation.js';
import { softDeleteOrganizationResources } from '#lib/server/project-deletion.js';

export type ProjectListResult = {
	id: string;
	projectName: string;
	ownerUserId: string;
	creationDate: number;
	role: ProjectRole;
}[];

export interface ProjectMemberInfo {
	email: string;
	name: string;
	permissions: ProjectRole;
	userId: string;
}

export interface ProjectDetails {
	creationDate: number;
	id: string;
	members: ProjectMemberInfo[];
	ownerEmail: string;
	ownerName: string;
	ownerUserId: string;
	projectName: string;
}

export interface GetProjectInput {
	projectId: string;
}
export interface CreateProjectInput {
	idempotencyKey: string;
	name: string;
}
export interface DeleteProjectInput {
	projectId: string;
}
export interface UpdateProjectInput {
	name: string;
	projectId: string;
}
export interface AddMemberInput {
	email: string;
	permissions: 'admin' | 'read_write' | 'read';
	projectId: string;
}
export interface UpdateMemberRoleInput {
	permissions: 'admin' | 'read_write' | 'read';
	projectId: string;
	userId: string;
}
export interface RemoveMemberInput {
	projectId: string;
	userId: string;
}

const assignableMemberRoles: readonly PermissionLevel[] = ['admin', 'read_write', 'read'];

function toProjectRole(role: string): ProjectRole {
	return projectRoles.includes(role as ProjectRole) ? (role as ProjectRole) : 'read';
}

export async function listProjects(): Promise<ProjectListResult> {
	const { db, user } = requireUser();
	const userId = user.id;
	const memberships = await db.query.member.findMany({
		where: eq(member.userId, userId),
		with: { organization: { with: { members: true } } }
	});

	return memberships.flatMap((membership) => {
		const org = membership.organization;
		if (!org || org.deletedAt !== null) {
			return [];
		}
		const owner = org.members.find((item: { role: string }) => item.role === 'owner');
		return [
			{
				id: org.id,
				projectName: org.name,
				ownerUserId: owner?.userId ?? userId,
				creationDate: org.createdAt.getTime(),
				role: toProjectRole(membership.role)
			}
		];
	}) satisfies ProjectListResult;
}

export async function getProject(input: GetProjectInput): Promise<ProjectDetails | null> {
	const { db, user } = requireUser();
	if (!(await projectExists(db, user.id, input.projectId))) {
		return null;
	}
	await requireProjectAccess(db, user.id, input.projectId);

	const org = await db.query.organization.findFirst({
		where: eq(organization.id, input.projectId),
		with: { members: { with: { user: true } } }
	});

	if (!org) {
		return null;
	}

	const owner =
		org.members.find((item: { role: string }) => item.role === 'owner') ?? org.members[0];
	const ownerUser = owner?.user;

	return {
		id: org.id,
		projectName: org.name,
		ownerUserId: owner?.userId ?? '',
		ownerName: ownerUser?.name ?? 'Unknown',
		ownerEmail: ownerUser?.email ?? '',
		creationDate: org.createdAt.getTime(),
		members: org.members
			.filter((item: { role: string }) => item.role !== 'owner')
			.map((item) => ({
				userId: item.userId,
				name: item.user?.name ?? 'Unknown',
				email: item.user?.email ?? '',
				permissions: toProjectRole(item.role)
			}))
	};
}

export function createProject(input: CreateProjectInput): Promise<{ id: string }> {
	const { db, user } = requireUser();
	const name = toProjectName(input.name);
	return withIdempotency(
		db,
		{
			key: input.idempotencyKey,
			operation: 'projects.createProject',
			args: { name, userId: user.id }
		},
		async () => {
			const { id } = await createOwnedProject(name, user.id);
			captureServerEvent('project_created', {}, { projectId: id });
			return { id };
		}
	);
}

export async function deleteProject(input: DeleteProjectInput): Promise<void> {
	const { db, user } = requireUser();
	await requireProjectAccess(db, user.id, input.projectId, 'owner');

	await softDeleteOrganizationResources(db, input.projectId);
	captureServerEvent('project_deleted', {}, { projectId: input.projectId });
}

export async function updateProject(input: UpdateProjectInput): Promise<void> {
	const { db, user } = requireUser();
	await requireProjectAccess(db, user.id, input.projectId, 'admin');

	await db
		.update(organization)
		.set({ name: toProjectName(input.name) })
		.where(eq(organization.id, input.projectId));

	runInBackground(
		updateProjectCustomer(input.projectId),
		`sync autumn customer update for project ${input.projectId}`
	);
	captureServerEvent('project_renamed', {}, { projectId: input.projectId });
}

export async function addMember(input: AddMemberInput): Promise<void> {
	const { db, user } = requireUser();
	await requireProjectAccess(db, user.id, input.projectId, 'admin');

	await initAuth().api.createInvitation({
		headers: betterAuthSessionHeaders(),
		body: {
			email: input.email.trim(),
			role: input.permissions,
			organizationId: input.projectId,
			resend: true
		}
	});
	captureServerEvent(
		'project_member_invited',
		{ permissions: input.permissions },
		{ projectId: input.projectId }
	);
}

export async function updateMemberRole(input: UpdateMemberRoleInput): Promise<void> {
	const { db, user } = requireUser();
	await requireProjectAccess(db, user.id, input.projectId, 'admin');

	if (!assignableMemberRoles.includes(input.permissions)) {
		throw new Invalid('Invalid project role');
	}

	const [updated] = await db
		.update(member)
		.set({ role: input.permissions })
		.where(
			and(
				eq(member.organizationId, input.projectId),
				eq(member.userId, input.userId),
				ne(member.role, 'owner')
			)
		)
		.returning({ id: member.id });
	if (!updated) {
		throw new Conflict("That member's role can't be changed");
	}
	captureServerEvent(
		'project_member_role_updated',
		{ member_user_id: input.userId, permissions: input.permissions },
		{ projectId: input.projectId }
	);
}

export async function removeMember(input: RemoveMemberInput): Promise<void> {
	const { db, user } = requireUser();
	await requireProjectAccess(db, user.id, input.projectId, 'admin');

	const target = await db.query.member.findFirst({
		where: and(eq(member.organizationId, input.projectId), eq(member.userId, input.userId))
	});
	if (!target) {
		return;
	}
	if (target.role === 'owner') {
		throw new Conflict('Project owner cannot be removed');
	}

	await db.delete(member).where(and(eq(member.id, target.id), ne(member.role, 'owner')));
	captureServerEvent(
		'project_member_removed',
		{ member_user_id: input.userId, previous_role: target.role },
		{ projectId: input.projectId }
	);
}
