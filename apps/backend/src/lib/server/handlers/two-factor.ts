import type {
	TotpResetChoice,
	TotpResetEmailUnverifiedError,
	TwoFactorDisableMethod,
	VerificationAttemptsExceededError,
	VerificationCodeCooldownError
} from 'stack-shared/auth';
import { Forbidden, Invalid, Unauthenticated } from 'stack-shared/errors';
import { ok, type Result } from 'stack-shared/result';
import TotpResetCodeEmail from '#lib/emails/totp-reset-code.svelte';
import { initAuth, VERIFIED_2FA_DISABLE_HEADER } from '#lib/server/auth.js';
import { requireUser } from '#lib/server/auth-context.js';
import { betterAuthSessionHeaders, findSession } from '#lib/server/authenticate.js';
import { runInBackground } from '#lib/server/background.js';
import { type Database, initDrizzle } from '#lib/server/db/index.js';
import { sendRenderedEmail } from '#lib/server/email.js';
import { sendSecurityAlertEmail } from '#lib/server/email-notifications.js';
import { getRuntimeEnv } from '#lib/server/env.js';
import { captureServerEvent } from '#lib/server/posthog.js';
import {
	beginTotpReset,
	checkTotpResetGrant,
	clearTotpResetGrant,
	normalizeTotpResetChoice,
	removeTotpWithVerifiedPassword,
	resolvePendingTwoFactorUser,
	type TotpResetUser,
	verifyTotpResetCode as verifyTotpResetEmailCode
} from '#lib/server/totp-reset.js';
import { verifyTotpCode } from '#lib/server/totp-verification.js';
import {
	VERIFICATION_CODE_TTL_MS,
	withStepUpAttemptLimit
} from '#lib/server/verification-codes.js';

export interface DisableTwoFactorWithVerificationInput {
	code: string;
	method: TwoFactorDisableMethod;
	password: string;
}
export interface VerifyTotpResetCodeInput {
	code: string;
}
export interface ConfirmTotpResetChoiceInput {
	choice: TotpResetChoice | 'reset-totp' | 'disable-totp';
	password: string;
}

export async function disableTwoFactorWithVerification(
	params: DisableTwoFactorWithVerificationInput
): Promise<Result<{ setCookie: string[] }, VerificationAttemptsExceededError>> {
	const { db, user } = requireUser();

	if (!params.password) {
		throw new Invalid('Enter your current password.');
	}

	const auth = initAuth();
	const setCookie: string[] = [];
	if (params.method === 'totp') {
		const verified = await verifyTotpCode(db, user.id, params.code);
		if (!verified.ok) {
			return verified;
		}
		setCookie.push(...verified.value.headers.getSetCookie());
	} else {
		const code = params.code.trim();
		if (!code) {
			throw new Invalid('Enter a backup code.');
		}

		const verified = await withStepUpAttemptLimit(db, user.id, () =>
			auth.api.verifyBackupCode({
				headers: betterAuthSessionHeaders(),
				body: { code, disableSession: true, trustDevice: false },
				returnHeaders: true
			})
		);
		if (!verified.ok) {
			return verified;
		}
		setCookie.push(...verified.value.headers.getSetCookie());
	}

	const headers = betterAuthSessionHeaders();
	headers.set(VERIFIED_2FA_DISABLE_HEADER, getRuntimeEnv().BETTER_AUTH_SECRET);

	const disabled = await auth.api.disableTwoFactor({
		headers,
		body: { password: params.password },
		returnHeaders: true
	});
	setCookie.push(...disabled.headers.getSetCookie());

	runInBackground(
		sendSecurityAlertEmail({
			to: user.email,
			userName: user.name,
			alertType: 'Two-factor authentication disabled',
			message: 'Authenticator app two-factor authentication was disabled for your Stack account.',
			actionUrl: getRuntimeEnv().ORIGIN
		}),
		'two-factor disabled alert'
	);
	captureServerEvent('two_factor_disabled', { verification_method: params.method });

	return ok({ setCookie });
}

async function resolveTotpResetUser(db: Database, cookie: string): Promise<TotpResetUser> {
	const { current } = await findSession(cookie);
	if (current) {
		throw new Forbidden('Two-factor authentication cannot be reset while signed in.');
	}

	const pending = await resolvePendingTwoFactorUser(db, cookie, getRuntimeEnv().BETTER_AUTH_SECRET);
	if (!pending) {
		throw new Unauthenticated();
	}
	return pending;
}

export async function sendTotpResetCode(
	cookie: string
): Promise<Result<void, VerificationCodeCooldownError>> {
	const db = initDrizzle();
	const user = await resolveTotpResetUser(db, cookie);

	const issued = await beginTotpReset(db, user.id);
	if (!issued.ok) {
		return issued;
	}
	const code = issued.value;

	await sendRenderedEmail({
		component: TotpResetCodeEmail,
		props: { userName: user.name, code, expiresInMinutes: VERIFICATION_CODE_TTL_MS / 60_000 },
		subject: 'Reset your Stack two-factor authentication',
		to: user.email
	});
	return ok();
}

export async function verifyTotpResetCode(cookie: string, params: VerifyTotpResetCodeInput) {
	const db = initDrizzle();
	const user = await resolveTotpResetUser(db, cookie);

	await verifyTotpResetEmailCode(db, user.id, params.code);

	return { verified: true };
}

export async function confirmTotpResetChoice(
	cookie: string,
	params: ConfirmTotpResetChoiceInput
): Promise<
	Result<
		{ choice: TotpResetChoice; signInEmail: string },
		TotpResetEmailUnverifiedError | VerificationAttemptsExceededError
	>
> {
	const db = initDrizzle();
	const user = await resolveTotpResetUser(db, cookie);

	const choice = normalizeTotpResetChoice(params.choice);
	if (!choice) {
		throw new Invalid('Choose whether to reset or disable two-factor authentication.');
	}
	if (!params.password) {
		throw new Invalid('Enter your current password.');
	}

	const grant = await checkTotpResetGrant(db, user.id);
	if (!grant.ok) {
		return grant;
	}

	const auth = initAuth();
	const authContext = await auth.$context;
	const removed = await withStepUpAttemptLimit(db, user.id, () =>
		removeTotpWithVerifiedPassword(db, user.id, params.password, (hash, password) =>
			authContext.password.verify({ hash, password })
		)
	);
	if (!removed.ok) {
		return removed;
	}
	await clearTotpResetGrant(db, user.id);
	runInBackground(
		sendSecurityAlertEmail({
			to: user.email,
			userName: user.name,
			alertType:
				choice === 'reset'
					? 'Two-factor authentication reset'
					: 'Two-factor authentication disabled',
			message:
				choice === 'reset'
					? 'Authenticator app two-factor authentication was reset for your Stack account during sign-in. The old authenticator no longer works. Finish setting up the new one to turn two-factor authentication back on.'
					: 'Authenticator app two-factor authentication was disabled for your Stack account during sign-in.',
			actionUrl: getRuntimeEnv().ORIGIN
		}),
		'two-factor reset alert'
	);
	captureServerEvent('totp_reset_completed', { choice }, { distinctId: user.id });
	return ok({ choice, signInEmail: user.email });
}
