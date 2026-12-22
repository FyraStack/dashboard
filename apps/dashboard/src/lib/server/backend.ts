import { env } from 'cloudflare:workers';
import { type Cookies, error } from '@sveltejs/kit';
import type { Api } from 'stack-backend';
import { httpStatusFor, readStackError } from 'stack-shared/errors';
import { requestMeta } from 'stack-shared/request-meta';
import { ok, type Result } from 'stack-shared/result';
import { getRequestEvent } from '$app/server';

export type Me = Awaited<ReturnType<Service<Api>['auth']>>;

type TwoFactorReset = Awaited<ReturnType<Service<Api>['twoFactorReset']>>;

type CookieOptions = NonNullable<Parameters<Cookies['set']>[2]>;

interface SetCookie {
	name: string;
	options: CookieOptions;
	value: string;
}

async function createCaller(request: Request): Promise<Me> {
	if (process.env.ACCESSIBILITY_FIXTURES === '1') {
		const { createFixtureCaller } = await import('#lib/server/accessibility-fixtures.js');
		return createFixtureCaller() as unknown as Me;
	}
	return env.BACKEND.auth({ session: request.headers.get('cookie') ?? '' }, requestMeta(request));
}

function requestCaller(): Promise<Me> {
	const { locals, request } = getRequestEvent();
	locals.backend ??= createCaller(request);
	return locals.backend;
}

function throwHttpError(cause: unknown): never {
	const known = readStackError(cause);
	if (known) {
		error(httpStatusFor(known.code), known.message);
	}
	throw cause;
}

export async function backend<R>(call: (me: Me) => R): Promise<Awaited<R>> {
	try {
		return await call(await requestCaller());
	} catch (cause) {
		return throwHttpError(cause);
	}
}

export async function twoFactorReset<R>(call: (reset: TwoFactorReset) => R): Promise<Awaited<R>> {
	const { request } = getRequestEvent();
	const cookie = request.headers.get('cookie') ?? '';
	try {
		return await call(await env.BACKEND.twoFactorReset(cookie, requestMeta(request)));
	} catch (cause) {
		return throwHttpError(cause);
	}
}

export async function currentSession() {
	try {
		const me = await requestCaller();
		return await me.session();
	} catch (cause) {
		if (readStackError(cause)?.code === 'unauthenticated') {
			return null;
		}
		return throwHttpError(cause);
	}
}

function parseSameSite(value: string): CookieOptions['sameSite'] {
	const normalized = value.toLowerCase();
	if (normalized === 'lax' || normalized === 'strict' || normalized === 'none') {
		return normalized;
	}
	return undefined;
}

function parsePriority(value: string): CookieOptions['priority'] {
	const normalized = value.toLowerCase();
	if (normalized === 'low' || normalized === 'medium' || normalized === 'high') {
		return normalized;
	}
	return undefined;
}

function applyAttribute(options: CookieOptions, key: string, value: string) {
	switch (key) {
		case 'path':
			options.path = value || '/';
			break;
		case 'domain':
			options.domain = value || undefined;
			break;
		case 'max-age': {
			const maxAge = Number.parseInt(value, 10);
			if (Number.isFinite(maxAge)) {
				options.maxAge = maxAge;
			}
			break;
		}
		case 'expires': {
			const expires = new Date(value);
			if (!Number.isNaN(expires.getTime())) {
				options.expires = expires;
			}
			break;
		}
		case 'httponly':
			options.httpOnly = true;
			break;
		case 'secure':
			options.secure = true;
			break;
		case 'partitioned':
			options.partitioned = true;
			break;
		case 'samesite':
			options.sameSite = parseSameSite(value);
			break;
		case 'priority':
			options.priority = parsePriority(value);
			break;
		default:
			break;
	}
}

function parseSetCookie(header: string): SetCookie | null {
	const [pair = '', ...attributes] = header.split(';');
	const separator = pair.indexOf('=');
	const name = separator === -1 ? '' : pair.slice(0, separator).trim();
	if (!name) {
		return null;
	}

	const options: CookieOptions = { path: '/', httpOnly: false, secure: false };
	for (const attribute of attributes) {
		const equals = attribute.indexOf('=');
		const key = (equals === -1 ? attribute : attribute.slice(0, equals)).trim().toLowerCase();
		const value = equals === -1 ? '' : attribute.slice(equals + 1).trim();
		applyAttribute(options, key, value);
	}

	return { name, value: pair.slice(separator + 1).trim(), options };
}

function isExpired({ maxAge, expires }: CookieOptions) {
	if (maxAge !== undefined) {
		return maxAge <= 0;
	}
	return expires !== undefined && expires.getTime() <= Date.now();
}

const keepEncoded = (value: string) => value;

export function applySetCookies(setCookie: readonly string[]) {
	const { cookies } = getRequestEvent();
	for (const header of setCookie) {
		const cookie = parseSetCookie(header);
		if (!cookie) {
			continue;
		}

		if (isExpired(cookie.options)) {
			const { maxAge: _maxAge, expires: _expires, ...options } = cookie.options;
			cookies.delete(cookie.name, options);
		} else {
			cookies.set(cookie.name, cookie.value, { ...cookie.options, encode: keepEncoded });
		}
	}
}

export async function withSetCookie<E>(
	call: (me: Me) => Promise<Result<{ setCookie: readonly string[] }, E>>
): Promise<Result<void, E>> {
	const result = await backend(call);
	if (!result.ok) {
		return result;
	}
	applySetCookies(result.value.setCookie);
	return ok();
}
