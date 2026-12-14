import { eq } from 'drizzle-orm';
import type { StackError } from 'stack-shared/errors';
import type { PermissionLevel } from 'stack-shared/project-roles';
import { type Err, err, ok, type Result, unwrapOrThrow } from 'stack-shared/result';
import { requireAdmin, requireProjectAccess } from '#lib/server/auth-context.js';
import type { AppUser } from '#lib/server/context.js';
import type { Database } from '#lib/server/db/index.js';
import { vms } from '#lib/server/db/schema.js';
import { error, HttpError } from '#lib/server/http.js';

type VmRow = typeof vms.$inferSelect;

export async function requireVm(db: Database, vmId: string) {
	const row = await db.query.vms.findFirst({ where: eq(vms.id, vmId), with: { vmType: true } });
	if (!row) {
		error(404, `VM "${vmId}" not found`);
	}
	return row;
}

export async function requireVmAccess(
	db: Database,
	user: AppUser,
	vm: Pick<VmRow, 'ownerProjectId'>,
	level?: PermissionLevel | 'owner'
) {
	if (vm.ownerProjectId === null) {
		await requireAdmin(db, user.id);
		return;
	}
	await requireProjectAccess(db, user.id, vm.ownerProjectId, level);
}

export async function requireAccessibleVm(
	db: Database,
	user: AppUser,
	vmId: string,
	level?: PermissionLevel | 'owner'
) {
	const row = await requireVm(db, vmId);
	await requireVmAccess(db, user, row, level);
	return row;
}

type VmGuardFields = Pick<VmRow, 'name' | 'active' | 'status'>;

type VmNotReadyState = 'inactive' | 'deleting' | 'provisioning';

export type VmNotReadyError = StackError<'vm_not_ready'>;

function vmNotReady(vm: VmGuardFields, state: VmNotReadyState): Err<VmNotReadyError> {
	const messages: Record<VmNotReadyState, string> = {
		inactive: `VM "${vm.name}" is not active`,
		deleting: `VM "${vm.name}" is being deleted`,
		provisioning: `VM "${vm.name}" is still provisioning`
	};
	return err({ code: 'vm_not_ready', message: messages[state] });
}

export function checkPowerable(vm: VmGuardFields): Result<void, VmNotReadyError> {
	if (!vm.active) {
		return vmNotReady(vm, 'inactive');
	}
	if (vm.status === 'deleting') {
		return vmNotReady(vm, 'deleting');
	}
	return ok();
}

export function checkMutable(vm: VmGuardFields): Result<void, VmNotReadyError> {
	const powerable = checkPowerable(vm);
	if (!powerable.ok) {
		return powerable;
	}
	if (vm.status === 'provisioning') {
		return vmNotReady(vm, 'provisioning');
	}
	return ok();
}

function toConflict(e: VmNotReadyError) {
	return new HttpError(409, e.message);
}

export function assertPowerable(vm: VmGuardFields) {
	unwrapOrThrow(checkPowerable(vm), toConflict);
}

export function assertMutable(vm: VmGuardFields) {
	unwrapOrThrow(checkMutable(vm), toConflict);
}
