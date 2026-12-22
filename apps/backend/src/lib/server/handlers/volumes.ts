import { eq } from 'drizzle-orm';
import { Invalid, NotFound, type StackError } from 'stack-shared/errors';
import type { PermissionLevel } from 'stack-shared/project-roles';
import { err, ok, type Result } from 'stack-shared/result';
import { requireProjectAccess, requireUser } from '#lib/server/auth-context.js';
import { vms, volumes } from '#lib/server/db/schema.js';
import { captureServerEvent } from '#lib/server/posthog.js';

export interface VolumeAttachedError extends StackError<'volume_attached'> {
	vmId: string;
}

async function requireVolume(volumeId: string, level: PermissionLevel | 'owner') {
	const { db } = requireUser();
	const vol = await db.query.volumes.findFirst({ where: eq(volumes.id, volumeId) });
	if (!vol) {
		throw new NotFound('Volume not found');
	}
	await requireProjectAccess(vol.ownerProjectId, level);
	return vol;
}

export interface ListVolumesInput {
	projectId: string;
}

export async function listVolumes(params: ListVolumesInput) {
	const { db } = requireUser();
	await requireProjectAccess(params.projectId, 'read');

	return db.query.volumes.findMany({
		where: eq(volumes.ownerProjectId, params.projectId),
		columns: { id: true, name: true, size: true, associatedVmId: true }
	});
}

export interface CreateVolumeInput {
	name: string;
	projectId: string;
	size: number;
}

export async function createVolume(params: CreateVolumeInput) {
	const { db } = requireUser();
	await requireProjectAccess(params.projectId, 'read_write');

	const [inserted] = await db
		.insert(volumes)
		.values({
			name: params.name,
			size: params.size,
			ownerProjectId: params.projectId,
			createdAt: Date.now()
		})
		.returning();
	captureServerEvent(
		'volume_created',
		{ volume_id: inserted.id, size: params.size },
		{ projectId: params.projectId }
	);

	return { id: inserted.id };
}

export interface DeleteVolumeInput {
	volumeId: string;
}

export async function deleteVolume(
	params: DeleteVolumeInput
): Promise<Result<void, VolumeAttachedError>> {
	const { db } = requireUser();
	const vol = await requireVolume(params.volumeId, 'admin');

	if (vol.associatedVmId) {
		return err({
			code: 'volume_attached',
			message: 'Detach the volume from its VM before deleting it',
			vmId: vol.associatedVmId
		});
	}

	await db.delete(volumes).where(eq(volumes.id, params.volumeId));
	captureServerEvent(
		'volume_deleted',
		{ volume_id: vol.id, size: vol.size },
		{ projectId: vol.ownerProjectId }
	);
	return ok();
}

export interface AttachVolumeInput {
	vmId: string;
	volumeId: string;
}

export async function attachVolume(
	params: AttachVolumeInput
): Promise<Result<void, VolumeAttachedError>> {
	const { db } = requireUser();
	const vol = await requireVolume(params.volumeId, 'read_write');

	if (vol.associatedVmId) {
		return err({
			code: 'volume_attached',
			message: 'Volume is already attached to a VM',
			vmId: vol.associatedVmId
		});
	}

	const vm = await db.query.vms.findFirst({ where: eq(vms.id, params.vmId) });
	if (!vm) {
		throw new NotFound('VM not found');
	}
	if (vm.ownerProjectId !== vol.ownerProjectId) {
		throw new Invalid('Volume and VM must belong to the same project');
	}

	await db
		.update(volumes)
		.set({ associatedVmId: params.vmId })
		.where(eq(volumes.id, params.volumeId));
	captureServerEvent(
		'volume_attached',
		{ volume_id: vol.id, vm_id: params.vmId },
		{ projectId: vol.ownerProjectId }
	);
	return ok();
}

export interface DetachVolumeInput {
	volumeId: string;
}

export async function detachVolume(params: DetachVolumeInput) {
	const { db } = requireUser();
	const vol = await requireVolume(params.volumeId, 'read_write');

	await db.update(volumes).set({ associatedVmId: null }).where(eq(volumes.id, params.volumeId));
	captureServerEvent(
		'volume_detached',
		{ volume_id: vol.id, vm_id: vol.associatedVmId },
		{ projectId: vol.ownerProjectId }
	);
}
