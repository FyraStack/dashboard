import type { StackError } from './errors.ts';

export const authBasePath = '/api/auth';

export const pendingPasskeyHintCookie = 'pending_passkey_2fa_hint';

export const passwordResetTokenCookie = 'password_reset_token';

export type VerificationMethod = 'email' | 'totp' | 'passkey';

export const verificationMethods = [
	'email',
	'totp',
	'passkey'
] as const satisfies readonly VerificationMethod[];

export const totpResetChoices = ['reset', 'disable'] as const;

export type TotpResetChoice = (typeof totpResetChoices)[number];

export const sessionCookieNames = [
	'better-auth.session_token',
	'__Secure-better-auth.session_token',
	'better-auth-session_token',
	'__Secure-better-auth-session_token'
] as const;

export const twoFactorDisableMethods = ['totp', 'backupCode'] as const;

export type TwoFactorDisableMethod = (typeof twoFactorDisableMethods)[number];

export type VerificationCodeCooldownError = StackError<'code_recently_sent'>;

export type VerificationAttemptsExceededError = StackError<'too_many_attempts'>;

export interface VerificationMethodMismatchError extends StackError<'wrong_verification_method'> {
	requiredMethod: VerificationMethod;
}

export type TotpResetEmailUnverifiedError = StackError<'email_not_verified'>;

export type VerificationError =
	| VerificationCodeCooldownError
	| VerificationAttemptsExceededError
	| VerificationMethodMismatchError
	| TotpResetEmailUnverifiedError;
