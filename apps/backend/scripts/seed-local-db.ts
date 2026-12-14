import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hashPassword } from 'better-auth/crypto';
import { sql } from 'drizzle-orm';
import { account, member, organization, user } from '../src/lib/server/db/auth.schema.ts';
import {
	announcements,
	baseImages,
	projectBillingCustomers,
	supportTicketMessages,
	supportTickets,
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
const fedoraImageId = seedId(5, 3);
const ticketId = seedId(11, 1);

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

const fedoraImage = {
	id: fedoraImageId,
	filePath: 'stack-volumes:import/Fedora-Cloud-Base-Generic-45-1.4.x86_64.qcow2',
	name: 'Fedora',
	version: '45',
	description: 'Fedora 45 Cloud Base generic image',
	shortName: 'fedora',
	isOfficial: true,
	accentColor: '#51A2DA',
	isa: 'x86',
	sortOrder: 0
} satisfies typeof baseImages.$inferInsert;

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

async function seedIpamPrefixes(db: SeedDb) {
	await db.execute(sql.raw(await readFile(ipamSeedFile, 'utf8')));
}

async function seedSupportAndAnnouncements(db: SeedDb, now: number) {
	await db
		.insert(supportTickets)
		.values({
			id: ticketId,
			number: 1000,
			subject: 'Can I resize a server without losing data?',
			category: 'technical',
			status: 'pending',
			projectId: projectIds.team,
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
				body: 'I want to move my server to a bigger plan. Will the disk be kept as-is?',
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
		await tx
			.insert(baseImages)
			.values(fedoraImage)
			.onConflictDoUpdate({
				target: baseImages.id,
				set: {
					filePath: fedoraImage.filePath,
					version: fedoraImage.version,
					description: fedoraImage.description
				}
			});
		await seedIpamPrefixes(tx);
		await seedSupportAndAnnouncements(tx, now);
	});
}
