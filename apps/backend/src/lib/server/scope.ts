import { APIError } from 'better-auth/api';
import {
	Forbidden,
	Invalid,
	NotFound,
	RateLimited,
	readStackError,
	Unauthenticated
} from 'stack-shared/errors';
import { initAuth } from '#lib/server/auth.js';
import {
	type AppSession,
	type AppUser,
	type Context,
	contextFor,
	discardContext,
	runInContext,
	type Scope
} from '#lib/server/context.js';
import { closeRequestDb } from '#lib/server/db/index.js';
import { captureServerException } from '#lib/server/posthog.js';
import { captureSentryException } from '#lib/server/sentry.js';

interface SessionLookup {
	current: { session: AppSession; user: AppUser } | null;
	setCookie: string[];
}

const sessionsByScope = new WeakMap<Scope, Promise<SessionLookup>>();

async function lookupSession(headers: Headers): Promise<SessionLookup> {
	const { headers: responseHeaders, response } = await initAuth().api.getSession({
		headers,
		returnHeaders: true
	});
	return { current: response, setCookie: responseHeaders.getSetCookie() };
}

async function attachSession(scope: Scope, current: Context) {
	let pending = sessionsByScope.get(scope);
	if (!pending) {
		pending = lookupSession(current.request.headers);
		sessionsByScope.set(scope, pending);
		pending.catch(() => {
			if (sessionsByScope.get(scope) === pending) {
				sessionsByScope.delete(scope);
			}
		});
	}

	const resolved = await pending;
	current.setCookie = resolved.setCookie;
	if (resolved.current) {
		current.locals.session = resolved.current.session;
		current.locals.user = resolved.current.user;
		current.locals.activeProjectId = resolved.current.session.activeOrganizationId ?? null;
	}
}

function fromAuthError({ statusCode, body, message }: APIError): Error {
	const text = body?.message ?? message;
	switch (statusCode) {
		case 401:
			return new Unauthenticated(text);
		case 403:
			return new Forbidden(text);
		case 404:
			return new NotFound(text);
		case 429:
			return new RateLimited(text);
		default:
			return new Invalid(text);
	}
}

function asClientError(cause: unknown): Error | null {
	if (cause instanceof Error && readStackError(cause)) {
		return cause;
	}

	if (cause instanceof APIError && cause.statusCode >= 400 && cause.statusCode < 500) {
		return fromAuthError(cause);
	}

	return null;
}

function reportUnhandled(cause: unknown, current: Context) {
	console.error('Unhandled backend error', cause);
	captureServerException(cause, current);
	captureSentryException(cause, current);
}

function toTransportError(cause: unknown, current: Context): Error {
	const clientError = asClientError(cause);
	if (clientError) {
		return clientError;
	}

	reportUnhandled(cause, current);
	return Object.assign(new Error('Internal Error'), { name: 'StackError', code: 'internal' });
}

export function releaseScope(scope: Scope) {
	const current = discardContext(scope);
	sessionsByScope.delete(scope);
	if (current) {
		closeRequestDb(current);
	}
}

export async function inScope<T>(scope: Scope, fn: () => T | Promise<T>): Promise<T> {
	const current = contextFor(scope);
	try {
		return await runInContext(current, async () => {
			if (!scope.skipSession) {
				await attachSession(scope, current);
			}
			return await fn();
		});
	} catch (cause) {
		throw toTransportError(cause, current);
	} finally {
		if (!scope.retained) {
			releaseScope(scope);
		}
	}
}

export async function inSystemScope<T>(fn: () => T | Promise<T>): Promise<T> {
	const scope: Scope = { headers: {}, skipSession: true };
	const current = contextFor(scope);
	try {
		return await runInContext(current, fn);
	} catch (cause) {
		if (!asClientError(cause)) {
			reportUnhandled(cause, current);
		}
		throw cause;
	} finally {
		releaseScope(scope);
	}
}
