import { type } from 'arktype';
import { twoFactorDisableMethods } from 'stack-shared/auth';
import { totpResetChoice } from '#lib/remote/schemas.js';
import { twoFactorReset, withSetCookie } from '#lib/server/backend.js';
import { command } from '$app/server';

const disableTwoFactorParams = type({
	password: 'string',
	method: type.enumerated(...twoFactorDisableMethods),
	code: 'string'
});

export const disableTwoFactorWithVerification = command(disableTwoFactorParams, (input) =>
	withSetCookie((me) => me.account().disableTwoFactor(input))
);

export const sendTotpResetCode = command(() => twoFactorReset((reset) => reset.sendCode()));

const verifyTotpResetParams = type({ code: 'string' });

export const verifyTotpResetCode = command(verifyTotpResetParams, ({ code }) =>
	twoFactorReset((reset) => reset.verifyCode({ code }))
);

const confirmTotpResetParams = type({ password: 'string', choice: totpResetChoice });

export const confirmTotpResetChoice = command(confirmTotpResetParams, ({ choice, password }) =>
	twoFactorReset((reset) => reset.confirmChoice({ choice, password }))
);
