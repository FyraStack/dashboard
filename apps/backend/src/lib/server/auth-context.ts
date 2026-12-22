import { and, eq, or, sql } from 'drizzle-orm';
import { Forbidden, NotFound } from 'stack-shared/errors';
import { hasProjectRole, type PermissionLevel } from 'stack-shared/project-roles';
import { requireSession } from '#lib/server/authenticate.js';
import { type AppUser, context } from '#lib/server/context.js';
import { member, organization, user } from '#lib/server/db/auth.schema.js';
import { type Database, initDrizzle } from '#lib/server/db/index.js';

function hasAdminRole(role: string | null | undefined): boolean {
	return role?.split(',').includes('admin') ?? false;
}

export const adminUserCondition = or(
	eq(user.isAdmin, true),
	sql`'admin' = any(string_to_array(${user.role}, ','))`
);

export function isAdminUser(candidate: {
	role?: string | null;
	isAdmin?: boolean | null;
}): boolean {
	return hasAdminRole(candidate.role) || Boolean(candidate.isAdmin);
}

export function requireUser(): { db: Database; user: AppUser } {
	return { db: initDrizzle(), user: requireSession().user };
}

function cachedLookup<T>(key: string, compute: () => Promise<T>): Promise<T> {
	const { locals } = context();
	locals.accessCache ??= new Map();
	const cache = locals.accessCache;
	const existing = cache.get(key) as Promise<T> | undefined;
	if (existing) {
		return existing;
	}

	const lookup = compute();
	cache.set(key, lookup);
	return lookup;
}

export async function requireAdminUser(): Promise<{ db: Database; user: AppUser }> {
	const caller = requireUser();
	const { db } = caller;
	const userId = caller.user.id;
	const isAdmin = await cachedLookup(`is-admin:${userId}`, async () => {
		const currentUser = await db.query.user.findFirst({
			where: eq(user.id, userId)
		});

		if (hasAdminRole(currentUser?.role)) {
			return true;
		}

		if (currentUser?.isAdmin) {
			await db.update(user).set({ role: 'admin' }).where(eq(user.id, userId));
			return true;
		}

		return false;
	});

	if (!isAdmin) {
		throw new Forbidden('Admin permission required');
	}
	return caller;
}

type ProjectAccess = {
	projectId: string;
	role: string | null;
	disabled: boolean;
	deletedAt: number | null;
} | null;

function loadProjectAccess(projectId: string): Promise<ProjectAccess> {
	const { db, user: caller } = requireUser();
	return cachedLookup(`project-access:${caller.id}:${projectId}`, async () => {
		const [projectAccess] = await db
			.select({
				projectId: organization.id,
				role: member.role,
				disabled: organization.disabled,
				deletedAt: organization.deletedAt
			})
			.from(organization)
			.leftJoin(
				member,
				and(eq(member.organizationId, organization.id), eq(member.userId, caller.id))
			)
			.where(eq(organization.id, projectId))
			.limit(1);

		return (projectAccess ?? null) as ProjectAccess;
	});
}

export async function requireProjectAccess(
	projectId: string,
	minLevel: PermissionLevel | 'owner'
): Promise<void> {
	const projectAccess = await loadProjectAccess(projectId);

	if (!projectAccess || projectAccess.deletedAt !== null) {
		throw new NotFound(`Project "${projectId}" not found`);
	}

	if (projectAccess.disabled) {
		throw new Forbidden('This project has been disabled');
	}

	if (!(projectAccess.role && hasProjectRole(projectAccess.role, minLevel))) {
		throw new Forbidden('Insufficient project permissions');
	}
}

export async function projectExists(projectId: string) {
	const projectAccess = await loadProjectAccess(projectId);
	return projectAccess !== null && projectAccess.deletedAt === null;
}

export async function getProjectMemberRole(projectId: string): Promise<string | null> {
	const projectAccess = await loadProjectAccess(projectId);
	return projectAccess?.role ?? null;
}
