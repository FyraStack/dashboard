import { Invalid } from 'stack-shared/errors';
import { initAuth } from '#lib/server/auth.js';
import { requireUser } from '#lib/server/auth-context.js';
import { betterAuthSessionHeaders } from '#lib/server/authenticate.js';
import { captureServerEvent } from '#lib/server/posthog.js';
import {
	findVerification,
	storeVerification,
	verificationIdentifiers
} from '#lib/server/verification-codes.js';

const EMAIL_CHANGE_TTL_MS = 60 * 60 * 1000;

export interface RequestEmailChangeInput {
	callbackURL: string;
	newEmail: string;
}

export async function getPendingEmailChange() {
	const { db, user: sessionUser } = requireUser();

	const pending = await findVerification(
		db,
		verificationIdentifiers.pendingEmailChange(sessionUser.id)
	);

	return pending?.value ?? null;
}

export async function requestEmailChange(params: RequestEmailChangeInput) {
	const { db, user: sessionUser } = requireUser();

	const newEmail = params.newEmail.trim().toLowerCase();
	if (!newEmail) {
		throw new Invalid('Enter an email address.');
	}
	if (newEmail === sessionUser.email.toLowerCase()) {
		throw new Invalid('Email is the same.');
	}

	await initAuth().api.changeEmail({
		headers: betterAuthSessionHeaders(),
		body: { newEmail, callbackURL: params.callbackURL }
	});

	await storeVerification(db, {
		identifier: verificationIdentifiers.pendingEmailChange(sessionUser.id),
		value: newEmail,
		ttlMs: EMAIL_CHANGE_TTL_MS
	});

	captureServerEvent('email_change_requested');

	return { email: newEmail };
}
