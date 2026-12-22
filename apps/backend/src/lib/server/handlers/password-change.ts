import { and, eq } from 'drizzle-orm';
import type {
	VerificationAttemptsExceededError,
	VerificationCodeCooldownError,
	VerificationMethod
} from 'stack-shared/auth';
import { ok, type Result } from 'stack-shared/result';
import PasswordChangeCodeEmail from '#lib/emails/password-change-code.svelte';
import { initAuth } from '#lib/server/auth.js';
import { requireUser } from '#lib/server/auth-context.js';
import { betterAuthSessionHeaders } from '#lib/server/authenticate.js';
import type { AppUser } from '#lib/server/context.js';
import { account } from '#lib/server/db/auth.schema.js';
import type { Database } from '#lib/server/db/index.js';
import { sendRenderedEmail } from '#lib/server/email.js';
import { captureServerEvent } from '#lib/server/posthog.js';
import { verifyTotpCode } from '#lib/server/totp-verification.js';
import {
	consumeProof,
	consumeVerificationCode,
	issueFreshVerificationCode,
	restoreVerification,
	VERIFICATION_CODE_TTL_MS,
	verificationIdentifiers,
	withStepUpAttemptLimit
} from '#lib/server/verification-codes.js';

export interface ConfirmPasswordChangeWithEmailInput {
	code: string;
	currentPassword: string;
	newPassword: string;
}
export interface ConfirmPasswordChangeWithTotpInput {
	code: string;
	currentPassword: string;
	newPassword: string;
}
export interface ConfirmPasswordChangeWithPasskeyInput {
	currentPassword: string;
	newPassword: string;
}

interface Passwords {
	currentPassword: string;
	newPassword: string;
}

interface Proof {
	cookies: string[];
	restore?: () => Promise<void>;
}

async function changePasswordOauth(newPassword: string): Promise<string[]> {
	const auth = initAuth();

	const passwordSet = await auth.api.setPassword({
		headers: betterAuthSessionHeaders(),
		body: { newPassword },
		returnHeaders: true
	});
	const sessionsRevoked = await auth.api.revokeOtherSessions({
		headers: betterAuthSessionHeaders(),
		returnHeaders: true
	});

	return [...passwordSet.headers.getSetCookie(), ...sessionsRevoked.headers.getSetCookie()];
}

async function changePassword(currentPassword: string, newPassword: string): Promise<string[]> {
	const auth = initAuth();

	const changed = await auth.api.changePassword({
		headers: betterAuthSessionHeaders(),
		body: { currentPassword, newPassword, revokeOtherSessions: true },
		returnHeaders: true
	});

	return changed.headers.getSetCookie();
}

async function hasCredentialPassword(db: Database, userId: string) {
	const [credentialAccount] = await db
		.select({ id: account.id })
		.from(account)
		.where(and(eq(account.userId, userId), eq(account.providerId, 'credential')))
		.limit(1);

	return !!credentialAccount;
}

async function changeOwnPassword(db: Database, userId: string, passwords: Passwords) {
	return (await hasCredentialPassword(db, userId))
		? await changePassword(passwords.currentPassword, passwords.newPassword)
		: await changePasswordOauth(passwords.newPassword);
}

type PasswordChangeResult = Promise<
	Result<{ setCookie: string[] }, VerificationAttemptsExceededError>
>;

async function confirmPasswordChange(
	method: VerificationMethod,
	passwords: Passwords,
	prove: (user: AppUser, db: Database) => Promise<Result<Proof, VerificationAttemptsExceededError>>
): PasswordChangeResult {
	const { db, user } = requireUser();

	const proved = await prove(user, db);
	if (!proved.ok) {
		return proved;
	}
	const proof = proved.value;
	let passwordCookies: string[];
	try {
		passwordCookies = await changeOwnPassword(db, user.id, passwords);
	} catch (err) {
		await proof.restore?.();
		throw err;
	}
	captureServerEvent('password_changed', { verification_method: method });

	return ok({ setCookie: [...proof.cookies, ...passwordCookies] });
}

export async function sendPasswordChangeCode(): Promise<
	Result<void, VerificationCodeCooldownError>
> {
	const { db, user } = requireUser();

	const issued = await issueFreshVerificationCode(
		db,
		verificationIdentifiers.passwordChangeCode(user.id)
	);
	if (!issued.ok) {
		return issued;
	}
	const code = issued.value;

	await sendRenderedEmail({
		component: PasswordChangeCodeEmail,
		props: { userName: user.name, code, expiresInMinutes: VERIFICATION_CODE_TTL_MS / 60_000 },
		subject: 'Confirm your Stack password change',
		to: user.email
	});
	return ok();
}

export function hasPassword() {
	const { db, user } = requireUser();
	return hasCredentialPassword(db, user.id);
}

export function confirmPasswordChangeWithEmail(
	params: ConfirmPasswordChangeWithEmailInput
): PasswordChangeResult {
	return confirmPasswordChange('email', params, async (user, db) => {
		const consumed = await withStepUpAttemptLimit(db, user.id, () =>
			consumeVerificationCode(db, verificationIdentifiers.passwordChangeCode(user.id), params.code)
		);
		if (!consumed.ok) {
			return consumed;
		}
		return ok({ cookies: [], restore: () => restoreVerification(db, consumed.value) });
	});
}

export function confirmPasswordChangeWithTotp(
	params: ConfirmPasswordChangeWithTotpInput
): PasswordChangeResult {
	return confirmPasswordChange('totp', params, async (user, db) => {
		const verified = await verifyTotpCode(db, user.id, params.code);
		if (!verified.ok) {
			return verified;
		}
		return ok({ cookies: verified.value.headers.getSetCookie() });
	});
}

export function confirmPasswordChangeWithPasskey(
	params: ConfirmPasswordChangeWithPasskeyInput
): PasswordChangeResult {
	return confirmPasswordChange('passkey', params, async (user, db) => {
		const proof = await consumeProof(
			db,
			verificationIdentifiers.passwordChangePasskey(user.id),
			'Verify with your passkey before changing your password.'
		);
		return ok({ cookies: [], restore: () => restoreVerification(db, proof) });
	});
}
