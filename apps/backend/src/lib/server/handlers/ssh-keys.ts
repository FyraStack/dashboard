import { and, eq } from 'drizzle-orm';
import { Invalid, NotFound } from 'stack-shared/errors';
import { requireUser } from '#lib/server/auth-context.js';
import { sshKeys } from '#lib/server/db/schema.js';
import { withIdempotency } from '#lib/server/idempotency.js';
import { captureServerEvent } from '#lib/server/posthog.js';

const WHITESPACE_PATTERN = /\s+/;
const TRAILING_PADDING_PATTERN = /[=]+$/;

export interface CreateSshKeyInput {
	description?: string;
	idempotencyKey: string;
	name: string;
	publicKey: string;
}
export interface DeleteSshKeyInput {
	keyId: string;
}

export function listSshKeys() {
	const { db, user } = requireUser();

	return db.query.sshKeys.findMany({
		where: eq(sshKeys.userId, user.id)
	});
}

export async function createSshKey(params: CreateSshKeyInput) {
	const { db, user } = requireUser();

	const parts = params.publicKey.trim().split(WHITESPACE_PATTERN);
	if (parts.length < 2) {
		throw new Invalid('Invalid SSH public key format');
	}

	const [, keyData] = parts;
	let raw: Uint8Array;
	try {
		raw = Uint8Array.from(atob(keyData), (c) => c.charCodeAt(0));
	} catch (cause) {
		throw new Invalid('Invalid SSH public key: key data is not valid base64', { cause });
	}

	let fingerprint: string;
	try {
		const hash = await crypto.subtle.digest('SHA-256', raw as BufferSource);
		fingerprint = `SHA256:${btoa(String.fromCharCode(...new Uint8Array(hash))).replace(TRAILING_PADDING_PATTERN, '')}`;
	} catch (cause) {
		throw new Invalid('Invalid SSH public key: could not compute fingerprint', { cause });
	}

	const userId = user.id;
	const { idempotencyKey, ...operationArgs } = params;
	return withIdempotency(
		db,
		{ key: idempotencyKey, operation: 'sshKeys.createSshKey', args: { ...operationArgs, userId } },
		async () => {
			const [inserted] = await db
				.insert(sshKeys)
				.values({
					userId,
					name: params.name,
					publicKey: params.publicKey.trim(),
					fingerprint,
					description: params.description ?? null
				})
				.returning();

			captureServerEvent('ssh_key_created', { key_type: parts[0] });

			return { id: inserted.id, fingerprint: inserted.fingerprint };
		}
	);
}

export async function deleteSshKey(params: DeleteSshKeyInput) {
	const { db, user } = requireUser();

	const key = await db.query.sshKeys.findFirst({
		where: and(eq(sshKeys.id, params.keyId), eq(sshKeys.userId, user.id))
	});

	if (!key) {
		throw new NotFound('SSH key not found');
	}

	await db.delete(sshKeys).where(and(eq(sshKeys.id, params.keyId), eq(sshKeys.userId, user.id)));
	captureServerEvent('ssh_key_deleted');
}
