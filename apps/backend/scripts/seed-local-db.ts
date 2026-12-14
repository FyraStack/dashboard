import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hashPassword } from 'better-auth/crypto';
import { inArray, sql } from 'drizzle-orm';
import { hoursBetween, usageIdempotencyKey } from '../src/lib/server/billing/usage.ts';
import { account, member, organization, user } from '../src/lib/server/db/auth.schema.ts';
import {
	announcements,
	baseImages,
	billingMeters,
	billingUsageEvents,
	ipamAllocations,
	ipamPrefixes,
	projectBillingCustomers,
	supportTicketMessages,
	supportTickets,
	vms,
	vmTypes
} from '../src/lib/server/db/schema.ts';
import type { LocalDb } from './local-db.ts';

type SeedDb = Pick<LocalDb, 'execute' | 'insert' | 'select'>;

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
const seedPassword = 'fyradev123';
const ipamSeedFile = join(import.meta.dirname, '../../../dev/seed-ipam.sql');

function seedId(group: number, index: number) {
	return `01JZ0DEVSEED${String(group).padStart(7, '0')}${String(index).padStart(7, '0')}`;
}

const userIds = { admin: seedId(1, 1), member: seedId(1, 2) };
const projectIds = { team: seedId(3, 1), sandbox: seedId(3, 2) };
const vmTypeIds = { nano: seedId(4, 1), small: seedId(4, 2), medium: seedId(4, 3) };
const imageIds = { debian: seedId(5, 1), ubuntu: seedId(5, 2), fedora: seedId(5, 3) };
const vmIds = {
	web: seedId(7, 1),
	database: seedId(7, 2),
	buildRunner: seedId(7, 3),
	sandbox: seedId(7, 4)
};
const ticketId = seedId(11, 1);

const ipamCidrs = {
	ipv4: '203.0.113.0/24',
	ipv6Transit: '2001:db8:0:1::/64',
	ipv6Prefix: '2001:db8:100::/56'
};

const seededVmTypes = [
	{
		id: vmTypeIds.nano,
		name: 'Nano',
		isa: 'x86',
		cores: 1,
		ramCapacity: 1024,
		storageAmount: 20,
		rate: '0.006',
		cap: '4.00',
		autumnFeatureId: 'vm-nano',
		sortOrder: 0
	},
	{
		id: vmTypeIds.small,
		name: 'Small',
		isa: 'x86',
		cores: 2,
		ramCapacity: 4096,
		storageAmount: 50,
		rate: '0.015',
		cap: '10.00',
		autumnFeatureId: 'vm-small',
		sortOrder: 1
	},
	{
		id: vmTypeIds.medium,
		name: 'Medium',
		isa: 'x86',
		cores: 4,
		ramCapacity: 8192,
		storageAmount: 100,
		rate: '0.030',
		cap: '20.00',
		autumnFeatureId: 'vm-medium',
		sortOrder: 2
	}
] satisfies (typeof vmTypes.$inferInsert)[];

const seededImages = [
	{
		id: imageIds.debian,
		filePath: 'stack-volumes:import/debian-13-generic-amd64.qcow2',
		name: 'Debian',
		version: '13',
		description: 'Debian 13 (Trixie) generic cloud image',
		shortName: 'debian',
		isOfficial: true,
		accentColor: '#A81D33',
		isa: 'x86',
		sortOrder: 0
	},
	{
		id: imageIds.ubuntu,
		filePath: 'stack-volumes:import/ubuntu-24.04-server-cloudimg-amd64.qcow2',
		name: 'Ubuntu',
		version: '24.04 LTS',
		description: 'Ubuntu 24.04 LTS (Noble Numbat) server cloud image',
		shortName: 'ubuntu',
		isOfficial: true,
		accentColor: '#E95420',
		isa: 'x86',
		sortOrder: 1
	},
	{
		id: imageIds.fedora,
		filePath: 'stack-volumes:import/Fedora-Cloud-Base-Generic-44-1.7.x86_64.qcow2',
		name: 'Fedora',
		version: '44',
		description: 'Fedora 44 Cloud Base generic image',
		shortName: 'fedora',
		isOfficial: true,
		accentColor: '#51A2DA',
		isa: 'x86',
		sortOrder: 2
	}
] satisfies (typeof baseImages.$inferInsert)[];

interface SeededNetwork {
	ipv4?: string;
	ipv6Prefix: string;
	ipv6Transit: string;
	macAddress: string;
}

interface SeededVm {
	ageDays: number;
	baseImageId: string;
	id: string;
	lastKnownStatus: 'running' | 'stopped' | null;
	name: string;
	network?: SeededNetwork;
	projectId: string;
	status: 'ready' | 'error';
	statusError?: string;
	vmType: (typeof seededVmTypes)[number];
}

const seededVms: SeededVm[] = [
	{
		id: vmIds.web,
		name: 'web-01',
		projectId: projectIds.team,
		vmType: seededVmTypes[1],
		baseImageId: imageIds.debian,
		status: 'ready',
		lastKnownStatus: 'running',
		ageDays: 12,
		network: {
			macAddress: '02:F7:5D:00:00:01',
			ipv4: '203.0.113.201',
			ipv6Transit: '2001:db8:0:1::c9',
			ipv6Prefix: '2001:db8:100:c9::/64'
		}
	},
	{
		id: vmIds.database,
		name: 'db-01',
		projectId: projectIds.team,
		vmType: seededVmTypes[2],
		baseImageId: imageIds.ubuntu,
		status: 'ready',
		lastKnownStatus: 'stopped',
		ageDays: 20,
		network: {
			macAddress: '02:F7:5D:00:00:02',
			ipv4: '203.0.113.202',
			ipv6Transit: '2001:db8:0:1::ca',
			ipv6Prefix: '2001:db8:100:ca::/64'
		}
	},
	{
		id: vmIds.buildRunner,
		name: 'build-runner',
		projectId: projectIds.team,
		vmType: seededVmTypes[0],
		baseImageId: imageIds.fedora,
		status: 'error',
		statusError: 'Proxmox clone task failed: storage "stack-volumes" is out of space',
		lastKnownStatus: null,
		ageDays: 1
	},
	{
		id: vmIds.sandbox,
		name: 'sandbox-01',
		projectId: projectIds.sandbox,
		vmType: seededVmTypes[0],
		baseImageId: imageIds.fedora,
		status: 'ready',
		lastKnownStatus: 'running',
		ageDays: 5,
		network: {
			macAddress: '02:F7:5D:00:00:04',
			ipv6Transit: '2001:db8:0:1::cb',
			ipv6Prefix: '2001:db8:100:cb::/64'
		}
	}
];

function monthPeriod(at: number) {
	const date = new Date(at);
	return {
		start: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
		end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
	};
}

async function seedUsers(db: SeedDb, now: number) {
	const password = await hashPassword(seedPassword);
	await db
		.insert(user)
		.values([
			{
				id: userIds.admin,
				name: 'Dev Admin',
				email: 'admin@fyrastack.test',
				emailVerified: true,
				role: 'admin',
				isAdmin: true
			},
			{
				id: userIds.member,
				name: 'Dev Member',
				email: 'member@fyrastack.test',
				emailVerified: true,
				role: 'user'
			}
		])
		.onConflictDoNothing();
	await db
		.insert(account)
		.values(
			[userIds.admin, userIds.member].map((userId, index) => ({
				id: seedId(2, index + 1),
				accountId: userId,
				providerId: 'credential',
				userId,
				password,
				updatedAt: new Date(now)
			}))
		)
		.onConflictDoNothing();
}

async function seedProjects(db: SeedDb, now: number) {
	const createdAt = new Date(now - 30 * dayMs);
	await db
		.insert(organization)
		.values([
			{ id: projectIds.team, name: 'Fyra Dev Team', slug: 'fyra-dev-team', createdAt },
			{ id: projectIds.sandbox, name: 'Member Sandbox', slug: 'member-sandbox', createdAt }
		])
		.onConflictDoNothing();
	await db
		.insert(member)
		.values([
			{
				id: seedId(6, 1),
				organizationId: projectIds.team,
				userId: userIds.admin,
				role: 'owner',
				createdAt
			},
			{
				id: seedId(6, 2),
				organizationId: projectIds.team,
				userId: userIds.member,
				role: 'read_write',
				createdAt
			},
			{
				id: seedId(6, 3),
				organizationId: projectIds.sandbox,
				userId: userIds.member,
				role: 'owner',
				createdAt
			}
		])
		.onConflictDoNothing();
	await db
		.insert(projectBillingCustomers)
		.values(
			Object.values(projectIds).map((projectId) => ({
				projectId,
				autumnCustomerId: projectId,
				syncStatus: 'synced' as const,
				lastSyncedAt: now,
				createdAt: createdAt.getTime(),
				updatedAt: now
			}))
		)
		.onConflictDoNothing();
}

async function seedIpamPrefixIds(db: SeedDb) {
	await db.execute(sql.raw(await readFile(ipamSeedFile, 'utf8')));
	const prefixes = await db
		.select({ id: ipamPrefixes.id, cidr: ipamPrefixes.cidr })
		.from(ipamPrefixes)
		.where(inArray(ipamPrefixes.cidr, Object.values(ipamCidrs)));

	const prefixIdFor = (cidr: string) => {
		const prefix = prefixes.find((candidate) => candidate.cidr === cidr);
		if (!prefix) {
			throw new Error(`IPAM prefix ${cidr} is missing after running dev/seed-ipam.sql`);
		}
		return prefix.id;
	};

	return {
		ipv4: prefixIdFor(ipamCidrs.ipv4),
		ipv6Transit: prefixIdFor(ipamCidrs.ipv6Transit),
		ipv6Prefix: prefixIdFor(ipamCidrs.ipv6Prefix)
	};
}

function vmAllocations(
	vm: SeededVm,
	vmIndex: number,
	prefixIds: Awaited<ReturnType<typeof seedIpamPrefixIds>>
): (typeof ipamAllocations.$inferInsert)[] {
	if (!vm.network) {
		return [];
	}

	const { macAddress, ipv4, ipv6Transit, ipv6Prefix } = vm.network;
	const allocation = (index: number) => ({
		id: seedId(8, vmIndex * 10 + index),
		associatedVmId: vm.id,
		macAddress
	});

	return [
		...(ipv4
			? [
					{
						...allocation(1),
						ipamPrefixId: prefixIds.ipv4,
						family: 'ipv4' as const,
						address: ipv4,
						prefixLength: 32
					}
				]
			: []),
		{
			...allocation(2),
			ipamPrefixId: prefixIds.ipv6Transit,
			family: 'ipv6',
			address: ipv6Transit,
			prefixLength: 128
		},
		{
			...allocation(3),
			ipamPrefixId: prefixIds.ipv6Prefix,
			family: 'ipv6',
			prefix: ipv6Prefix,
			prefixLength: 64
		}
	];
}

function vmUsageEvents(vm: SeededVm, vmIndex: number, now: number, createdAt: number) {
	if (vm.status !== 'ready') {
		return [];
	}

	return Array.from({ length: vm.ageDays }, (_, day) => {
		const periodStart = createdAt + day * dayMs;
		const periodEnd = periodStart + dayMs;
		const usage = {
			resourceType: 'vm' as const,
			resourceId: vm.id,
			featureId: vm.vmType.autumnFeatureId,
			units: '1',
			periodStart,
			periodEnd
		};
		return {
			...usage,
			id: seedId(10, vmIndex * 100 + day + 1),
			projectId: vm.projectId,
			quantity: '24',
			idempotencyKey: usageIdempotencyKey(usage),
			syncStatus: 'synced' as const,
			syncedAt: Math.min(periodEnd + 5 * 60_000, now),
			createdAt: periodEnd
		};
	});
}

async function seedVms(db: SeedDb, now: number) {
	const prefixIds = await seedIpamPrefixIds(db);
	const month = monthPeriod(now);
	const createdAtFor = (vm: SeededVm) => now - vm.ageDays * dayMs;

	await db
		.insert(vms)
		.values(
			seededVms.map((vm) => ({
				id: vm.id,
				name: vm.name,
				ownerProjectId: vm.projectId,
				vmTypeId: vm.vmType.id,
				baseImageId: vm.baseImageId,
				backend: 'proxmox' as const,
				status: vm.status,
				statusError: vm.statusError,
				lastKnownStatus: vm.lastKnownStatus,
				lastKnownUptime: vm.lastKnownStatus === 'running' ? vm.ageDays * 86_400 : 0,
				lastKnownAt: vm.lastKnownStatus ? now : null,
				lastKnownIpv4: vm.network?.ipv4,
				lastKnownIpv6: vm.network?.ipv6Transit,
				creationDate: new Date(createdAtFor(vm)).toISOString().slice(0, 10),
				createdAt: createdAtFor(vm)
			}))
		)
		.onConflictDoNothing();
	await db
		.insert(ipamAllocations)
		.values(seededVms.flatMap((vm, index) => vmAllocations(vm, index, prefixIds)))
		.onConflictDoNothing();
	await db
		.insert(billingMeters)
		.values(
			seededVms.map((vm, index) => ({
				id: seedId(9, index + 1),
				projectId: vm.projectId,
				resourceType: 'vm' as const,
				resourceId: vm.id,
				featureId: vm.vmType.autumnFeatureId,
				units: '1',
				lastMeteredAt: vm.status === 'ready' ? now : createdAtFor(vm),
				capPeriodStart: month.start,
				capPeriodEnd: month.end,
				hoursThisPeriod:
					vm.status === 'ready'
						? hoursBetween(Math.max(month.start, createdAtFor(vm)), now).toFixed(6)
						: '0',
				createdAt: createdAtFor(vm)
			}))
		)
		.onConflictDoNothing();
	await db
		.insert(billingUsageEvents)
		.values(seededVms.flatMap((vm, index) => vmUsageEvents(vm, index, now, createdAtFor(vm))))
		.onConflictDoNothing();
}

async function seedSupportAndAnnouncements(db: SeedDb, now: number) {
	await db
		.insert(supportTickets)
		.values({
			id: ticketId,
			number: 1000,
			subject: 'Can I resize db-01 without losing data?',
			category: 'technical',
			status: 'pending',
			projectId: projectIds.team,
			vmId: vmIds.database,
			requesterUserId: userIds.member,
			openedByStaff: false,
			createdAt: now - 2 * dayMs,
			updatedAt: now - dayMs
		})
		.onConflictDoNothing();
	await db
		.insert(supportTicketMessages)
		.values([
			{
				id: seedId(11, 2),
				ticketId,
				authorUserId: userIds.member,
				staff: false,
				body: 'I want to move db-01 to a bigger plan. Will the disk be kept as-is?',
				createdAt: now - 2 * dayMs
			},
			{
				id: seedId(11, 3),
				ticketId,
				authorUserId: userIds.admin,
				staff: true,
				body: 'Yes, resizing keeps the existing disk and grows it to the new plan size.',
				createdAt: now - dayMs
			}
		])
		.onConflictDoNothing();
	await db
		.insert(announcements)
		.values({
			id: seedId(12, 1),
			title: 'Welcome to the local stack',
			body: 'This announcement comes from the local dev seed.',
			publishedAt: now - dayMs,
			createdAt: now - dayMs,
			updatedAt: now - dayMs
		})
		.onConflictDoNothing();
}

export async function seedLocalDb(db: LocalDb) {
	const now = Date.now();
	await db.transaction(async (tx) => {
		await seedUsers(tx, now);
		await seedProjects(tx, now);
		await tx.insert(vmTypes).values(seededVmTypes).onConflictDoNothing();
		await tx.insert(baseImages).values(seededImages).onConflictDoNothing();
		await seedVms(tx, now);
		await seedSupportAndAnnouncements(tx, now);
	});
}
