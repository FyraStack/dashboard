import { eq, inArray } from 'drizzle-orm';
import { Invalid, type StackError, Unavailable } from 'stack-shared/errors';
import {
	addressInCidr,
	applyPtrTemplate,
	isValidPtrHostname,
	reverseDnsNameForIp,
	sameAddress
} from 'stack-shared/ptr';
import { err, ok, type Result } from 'stack-shared/result';
import { BunnyClient, BunnyError, isBunnyConfigured } from '#lib/server/bunny.js';
import type { initDrizzle } from '#lib/server/db/index.js';
import { ipamPtrRecords, ipamSettings } from '#lib/server/db/schema.js';

type Db = ReturnType<typeof initDrizzle>;
type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];
type QueryableDb = Db | Transaction;

export interface PtrAllocation {
	address: string | null;
	family: 'ipv4' | 'ipv6';
	id: string;
	prefix: string | null;
	sourcePrefix: { bunnyDnsZone: string | null };
}

export type PtrAddressTakenError = StackError<'ptr_address_taken'>;

export interface PtrRecordValue {
	address: string;
	value: string;
}

export interface IpamPtrDefaults {
	defaultPtrFormatIpv4: string;
	defaultPtrFormatIpv6: string;
}

const settingsRowId = 'default';
const TRAILING_DOT = /\.$/;

export async function getIpamPtrDefaults(db: QueryableDb): Promise<IpamPtrDefaults> {
	const row = await db.query.ipamSettings.findFirst({
		where: eq(ipamSettings.id, settingsRowId)
	});

	return {
		defaultPtrFormatIpv4: row?.defaultPtrFormatIpv4 ?? '',
		defaultPtrFormatIpv6: row?.defaultPtrFormatIpv6 ?? ''
	};
}

export async function saveIpamPtrDefaults(db: QueryableDb, defaults: IpamPtrDefaults) {
	const values = {
		id: settingsRowId,
		defaultPtrFormatIpv4: defaults.defaultPtrFormatIpv4.trim() || null,
		defaultPtrFormatIpv6: defaults.defaultPtrFormatIpv6.trim() || null
	};

	await db
		.insert(ipamSettings)
		.values(values)
		.onConflictDoUpdate({
			target: ipamSettings.id,
			set: {
				defaultPtrFormatIpv4: values.defaultPtrFormatIpv4,
				defaultPtrFormatIpv6: values.defaultPtrFormatIpv6
			}
		});
}

function allocationCoversAddress(allocation: PtrAllocation, address: string) {
	if (allocation.address) {
		return sameAddress(address, allocation.address);
	}
	if (allocation.prefix) {
		return addressInCidr(address, allocation.prefix);
	}
	return false;
}

function ptrRecordName(address: string, zone: string) {
	const reverseName = reverseDnsNameForIp(address);
	if (!reverseName) {
		return null;
	}

	const suffix = `.${zone.toLowerCase()}`;
	if (!reverseName.endsWith(suffix)) {
		return null;
	}

	return reverseName.slice(0, -suffix.length);
}

async function resolveZone(client: BunnyClient, allocation: PtrAllocation, address: string) {
	const zoneDomain = allocation.sourcePrefix.bunnyDnsZone;
	if (!zoneDomain) {
		throw new Unavailable('This IP block has no Bunny DNS zone configured');
	}

	const recordName = ptrRecordName(address, zoneDomain);
	if (recordName === null) {
		throw new Invalid(`${address} is outside the configured DNS zone ${zoneDomain}`);
	}

	const zone = await client.findDnsZone(zoneDomain);
	if (!zone) {
		throw new Unavailable(`DNS zone ${zoneDomain} was not found in Bunny.net`);
	}

	return { zone, recordName };
}

export async function setPtrRecord(
	db: QueryableDb,
	allocation: PtrAllocation,
	rawAddress: string,
	rawValue: string
): Promise<Result<PtrRecordValue | null, PtrAddressTakenError>> {
	const address = rawAddress.trim();
	if (!allocationCoversAddress(allocation, address)) {
		throw new Invalid(`${address} is not part of this allocation`);
	}

	const value = rawValue.trim().replace(TRAILING_DOT, '').toLowerCase();
	if (!value) {
		return ok(await clearPtrRecord(db, allocation, address));
	}

	if (!isValidPtrHostname(value)) {
		throw new Invalid('Reverse DNS must be a valid hostname');
	}
	if (!isBunnyConfigured()) {
		throw new Unavailable('Reverse DNS management is not configured');
	}

	const client = new BunnyClient();
	const { zone, recordName } = await resolveZone(client, allocation, address);

	const existing = await db.query.ipamPtrRecords.findFirst({
		where: eq(ipamPtrRecords.address, address)
	});
	if (existing && existing.ipamAllocationId !== allocation.id) {
		return err({
			code: 'ptr_address_taken',
			message: `${address} already has a reverse DNS record on another allocation`
		});
	}

	let bunnyRecordId = existing?.bunnyRecordId ?? null;
	if (bunnyRecordId !== null) {
		try {
			await client.updatePtrRecord(zone.Id, bunnyRecordId, recordName, value);
		} catch (cause) {
			if (cause instanceof BunnyError && cause.status === 404) {
				bunnyRecordId = null;
			} else {
				throw cause;
			}
		}
	}
	let createdRecordId: number | null = null;
	if (bunnyRecordId === null) {
		const created = await client.createPtrRecord(zone.Id, recordName, value);
		bunnyRecordId = created.Id;
		createdRecordId = created.Id;
	}

	try {
		const [row] = await db
			.insert(ipamPtrRecords)
			.values({ ipamAllocationId: allocation.id, address, value, bunnyRecordId })
			.onConflictDoUpdate({
				target: ipamPtrRecords.address,
				set: { value, bunnyRecordId }
			})
			.returning();

		return ok({ address: row.address, value: row.value });
	} catch (cause) {
		if (createdRecordId !== null) {
			await client.deleteRecord(zone.Id, createdRecordId).catch((cleanupErr) => {
				console.warn(`Failed to roll back Bunny PTR record for ${address}`, cleanupErr);
			});
		}
		throw cause;
	}
}

async function clearPtrRecord(
	db: QueryableDb,
	allocation: PtrAllocation,
	address: string
): Promise<null> {
	const existing = await db.query.ipamPtrRecords.findFirst({
		where: eq(ipamPtrRecords.address, address)
	});
	if (!existing || existing.ipamAllocationId !== allocation.id) {
		return null;
	}

	if (existing.bunnyRecordId !== null && isBunnyConfigured()) {
		const zoneDomain = allocation.sourcePrefix.bunnyDnsZone;
		if (zoneDomain) {
			const client = new BunnyClient();
			const zone = await client.findDnsZone(zoneDomain);
			if (zone) {
				await client.deleteRecord(zone.Id, existing.bunnyRecordId);
			}
		}
	}

	await db.delete(ipamPtrRecords).where(eq(ipamPtrRecords.id, existing.id));
	return null;
}

export async function applyDefaultPtrRecords(db: QueryableDb, allocations: PtrAllocation[]) {
	if (!isBunnyConfigured()) {
		return;
	}

	const defaults = await getIpamPtrDefaults(db);

	for (const allocation of allocations) {
		if (!(allocation.address && allocation.sourcePrefix.bunnyDnsZone)) {
			continue;
		}

		const format =
			allocation.family === 'ipv4' ? defaults.defaultPtrFormatIpv4 : defaults.defaultPtrFormatIpv6;
		if (!format) {
			continue;
		}

		const value = applyPtrTemplate(format, allocation.address);
		if (!value) {
			console.warn(
				`Default PTR format for ${allocation.family} produced an invalid hostname for ${allocation.address}`
			);
			continue;
		}

		try {
			// biome-ignore lint/performance/noAwaitInLoops: db may be a transaction, which cannot run queries concurrently, and Bunny writes are paced one at a time
			const result = await setPtrRecord(db, allocation, allocation.address, value);
			if (!result.ok) {
				console.warn(
					`Failed to apply default PTR record for ${allocation.address}: ${result.error.message}`
				);
			}
		} catch (cause) {
			console.warn(`Failed to apply default PTR record for ${allocation.address}`, cause);
		}
	}
}

export async function deletePtrRecords(db: QueryableDb, allocations: PtrAllocation[]) {
	if (allocations.length === 0) {
		return;
	}

	const rows = await db.query.ipamPtrRecords.findMany({
		where: inArray(
			ipamPtrRecords.ipamAllocationId,
			allocations.map((allocation) => allocation.id)
		)
	});
	if (rows.length === 0) {
		return;
	}

	if (isBunnyConfigured()) {
		const zonesByAllocation = new Map(
			allocations.map((allocation) => [allocation.id, allocation.sourcePrefix.bunnyDnsZone])
		);
		const client = new BunnyClient();
		for (const row of rows) {
			if (row.bunnyRecordId === null) {
				continue;
			}
			const zoneDomain = zonesByAllocation.get(row.ipamAllocationId);
			if (!zoneDomain) {
				continue;
			}

			try {
				// biome-ignore lint/performance/noAwaitInLoops: Bunny DNS deletes are sent one at a time to stay within its rate limits
				const zone = await client.findDnsZone(zoneDomain);
				if (zone) {
					await client.deleteRecord(zone.Id, row.bunnyRecordId);
				}
			} catch (cause) {
				console.warn(`Failed to delete PTR record for ${row.address}`, cause);
			}
		}
	}

	await db.delete(ipamPtrRecords).where(
		inArray(
			ipamPtrRecords.id,
			rows.map((row) => row.id)
		)
	);
}
