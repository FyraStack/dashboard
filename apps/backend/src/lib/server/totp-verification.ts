import { Invalid } from 'stack-shared/errors';
import { initAuth } from '#lib/server/auth.js';
import { betterAuthSessionHeaders } from '#lib/server/authenticate.js';
import type { Database } from '#lib/server/db/index.js';
import { parseVerificationCode, withStepUpAttemptLimit } from '#lib/server/verification-codes.js';

const TOTP_CODE_LENGTH = 6;

export async function verifyTotpCode(db: Database, userId: string, input: string) {
	const code = parseVerificationCode(input, TOTP_CODE_LENGTH);
	if (!code) {
		throw new Invalid('Enter the verification code from your authenticator app.');
	}

	return await withStepUpAttemptLimit(db, userId, () =>
		initAuth().api.verifyTOTP({
			headers: betterAuthSessionHeaders(),
			body: { code, trustDevice: false },
			returnHeaders: true
		})
	);
}
