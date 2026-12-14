import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { withLocalDb } from './local-db.ts';
import { seedLocalDb } from './seed-local-db.ts';

const migrationsFolder = join(import.meta.dirname, '../drizzle');

await withLocalDb('Reset, migrated and seeded', async (db) => {
	await db.execute(
		sql.raw(
			'DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA IF EXISTS analytics CASCADE; DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;'
		)
	);
	await migrate(db, { migrationsFolder });
	await seedLocalDb(db);
});
