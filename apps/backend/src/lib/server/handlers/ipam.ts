import { eq } from 'drizzle-orm';
import { Conflict, NotFound } from 'stack-shared/errors';
import { ok, type Result } from 'stack-shared/result';
import { requireAdminUser } from '#lib/server/auth-context.js';
import { ipamAllocations, ipamPrefixes } from '#lib/server/db/schema.js';
import {
	type IpamPrefixFieldError,
	listIpamPrefixesWithStats,
	normalizeIpamPrefixInput
} from '#lib/server/ipam.js';
import { getIpamPtrDefaults, saveIpamPtrDefaults } from '#lib/server/ptr-records.js';

export interface CreateIpamPrefixInput {
	bunnyDnsZone?: string;
	cidr: string;
	disabled?: boolean;
	gatewayAddress?: string;
	ipv6UseTransitAddress?: boolean;
	name: string;
	whitelistEnd?: string;
	whitelistStart?: string;
}

export interface UpdateIpamPrefixInput extends CreateIpamPrefixInput {
	prefixId: string;
}

export interface SetIpamPrefixDisabledInput {
	disabled: boolean;
	prefixId: string;
}

export interface DeleteIpamPrefixInput {
	prefixId: string;
}

export interface UpdateIpamPtrDefaultFormatsInput {
	defaultPtrFormatIpv4: string;
	defaultPtrFormatIpv6: string;
}

export async function listIpamPrefixes() {
	const { db } = await requireAdminUser();
	return listIpamPrefixesWithStats(db);
}

type IpamPrefixRow = typeof ipamPrefixes.$inferSelect;

export async function createIpamPrefix(
	params: CreateIpamPrefixInput
): Promise<Result<IpamPrefixRow, IpamPrefixFieldError>> {
	const { db } = await requireAdminUser();
	const normalized = normalizeIpamPrefixInput(params);
	if (!normalized.ok) {
		return normalized;
	}

	const [inserted] = await db.insert(ipamPrefixes).values(normalized.value).returning();
	return ok(inserted);
}

export async function updateIpamPrefix(
	params: UpdateIpamPrefixInput
): Promise<Result<IpamPrefixRow, IpamPrefixFieldError>> {
	const { db } = await requireAdminUser();
	const existing = await db.query.ipamPrefixes.findFirst({
		where: eq(ipamPrefixes.id, params.prefixId)
	});
	if (!existing) {
		throw new NotFound('IPAM prefix not found');
	}

	const result = normalizeIpamPrefixInput(params);
	if (!result.ok) {
		return result;
	}
	const normalized = result.value;

	if (existing.ipv6UseTransitAddress !== normalized.ipv6UseTransitAddress) {
		const allocation = await db.query.ipamAllocations.findFirst({
			where: eq(ipamAllocations.ipamPrefixId, params.prefixId)
		});
		if (allocation) {
			throw new Conflict('IPv6 allocation mode cannot be changed with active allocations');
		}
	}

	const [updated] = await db
		.update(ipamPrefixes)
		.set(normalized)
		.where(eq(ipamPrefixes.id, params.prefixId))
		.returning();

	return ok(updated);
}

export async function setIpamPrefixDisabled(params: SetIpamPrefixDisabledInput) {
	const { db } = await requireAdminUser();
	const [updated] = await db
		.update(ipamPrefixes)
		.set({ disabled: params.disabled })
		.where(eq(ipamPrefixes.id, params.prefixId))
		.returning();

	if (!updated) {
		throw new NotFound('IPAM prefix not found');
	}
	return updated;
}

export async function deleteIpamPrefix(params: DeleteIpamPrefixInput) {
	const { db } = await requireAdminUser();
	const existing = await db.query.ipamPrefixes.findFirst({
		where: eq(ipamPrefixes.id, params.prefixId)
	});
	if (!existing) {
		throw new NotFound('IPAM prefix not found');
	}

	const allocation = await db.query.ipamAllocations.findFirst({
		where: eq(ipamAllocations.ipamPrefixId, params.prefixId)
	});
	if (allocation) {
		throw new Conflict('Prefixes with active allocations cannot be deleted');
	}

	await db.delete(ipamPrefixes).where(eq(ipamPrefixes.id, params.prefixId));
}

export async function getIpamPtrDefaultFormats() {
	const { db } = await requireAdminUser();
	return getIpamPtrDefaults(db);
}

export async function updateIpamPtrDefaultFormats(params: UpdateIpamPtrDefaultFormatsInput) {
	const { db } = await requireAdminUser();
	await saveIpamPtrDefaults(db, params);
	return getIpamPtrDefaults(db);
}
