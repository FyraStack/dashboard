import { Unauthenticated } from 'stack-shared/errors';
import { initAuth } from '#lib/server/auth.js';
import { type AppSession, type AppUser, context } from '#lib/server/context.js';

export interface Credential {
	session: string;
}

export async function findSession(
	cookie: string
): Promise<{ current: { session: AppSession; user: AppUser } | null; setCookie: string[] }> {
	const { headers, response } = await initAuth().api.getSession({
		headers: new Headers({ cookie }),
		returnHeaders: true
	});
	return { current: response, setCookie: headers.getSetCookie() };
}

export async function authenticate({ session: cookie }: Credential) {
	const { current, setCookie } = await findSession(cookie);
	if (current) {
		context().principal = { kind: 'session', ...current, cookie, setCookie };
	}
}

export function requireSession() {
	const { principal } = context();
	if (!principal) {
		throw new Unauthenticated();
	}
	return principal;
}

export function betterAuthSessionHeaders(): Headers {
	const { cookie } = requireSession();
	const { ip, userAgent } = context().meta;
	const headers = new Headers({ cookie });
	if (ip) {
		headers.set('x-forwarded-for', ip);
	}
	if (userAgent) {
		headers.set('user-agent', userAgent);
	}
	return headers;
}
