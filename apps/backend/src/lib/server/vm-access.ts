import { eq } from 'drizzle-orm';
import { Conflict, NotFound, type StackError } from 'stack-shared/errors';
import type { PermissionLevel } from 'stack-shared/project-roles';
import { type Err, err, ok, type Result, unwrapOrThrow } from 'stack-shared/result';
import { requireAdminUser, requireProjectAccess, requireUser } from '#lib/server/auth-context.js';
import type { Database } from '#lib/server/db/index.js';
import { vms } from '#lib/server/db/schema.js';

type VmRow = typeof vms.$inferSelect;

async function findVmOrThrow(db: Database, vmId: string) {
	const row = await db.query.vms.findFirst({ where: eq(vms.id, vmId), with: { vmType: true } });
	if (!row) {
		throw new NotFound(`VM "${vmId}" not found`);
	}
	return row;
}

export async function requireVmAccess(
	vm: Pick<VmRow, 'ownerProjectId'>,
	level: PermissionLevel | 'owner'
) {
	if (vm.ownerProjectId === null) {
		await requireAdminUser();
		return;
	}
	await requireProjectAccess(vm.ownerProjectId, level);
}

export async function requireVm(vmId: string, level: PermissionLevel | 'owner') {
	const { db } = requireUser();
	const row = await findVmOrThrow(db, vmId);
	await requireVmAccess(row, level);
	return row;
}

export async function requireVmAsAdmin(vmId: string) {
	const { db } = await requireAdminUser();
	return findVmOrThrow(db, vmId);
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
	return new Conflict(e.message);
}

export function assertPowerable(vm: VmGuardFields) {
	unwrapOrThrow(checkPowerable(vm), toConflict);
}

export function assertMutable(vm: VmGuardFields) {
	unwrapOrThrow(checkMutable(vm), toConflict);
}
