import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { parse } from 'pg-connection-string';

const localHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isLocalHost(host: string | null) {
	return Boolean(host && (localHosts.has(host) || host.startsWith('/')));
}

function resolveLocalConnectionString() {
	const connectionString =
		process.env.DATABASE_URL ||
		process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
	if (!connectionString) {
		throw new Error(
			'Set DATABASE_URL or CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in apps/backend/.env'
		);
	}

	const { host, database } = parse(connectionString);
	if (!isLocalHost(host)) {
		throw new Error(`Refusing to touch database on non-local host "${host ?? ''}"`);
	}

	return { connectionString, label: `${database ?? ''} on ${host}` };
}

function createLocalDb(connectionString: string) {
	return drizzle(new pg.Client({ connectionString }));
}

export type LocalDb = ReturnType<typeof createLocalDb>;

export async function withLocalDb(action: string, run: (db: LocalDb) => Promise<void>) {
	const { connectionString, label } = resolveLocalConnectionString();
	const db = createLocalDb(connectionString);
	await db.$client.connect();
	try {
		await run(db);
		console.log(`${action} ${label}`);
	} finally {
		await db.$client.end();
	}
}
