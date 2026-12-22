import { APIError } from 'better-auth/api';
import {
	Forbidden,
	Invalid,
	NotFound,
	RateLimited,
	readStackError,
	Unauthenticated
} from 'stack-shared/errors';
import {
	type Context,
	contextFor,
	discardContext,
	runInContext,
	type Scope
} from '#lib/server/context.js';
import { closeRequestDb } from '#lib/server/db/index.js';
import { captureServerException } from '#lib/server/posthog.js';
import { captureSentryException } from '#lib/server/sentry.js';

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
	if (current) {
		closeRequestDb(current);
	}
}

export async function inScope<T>(scope: Scope, fn: () => T | Promise<T>): Promise<T> {
	const current = contextFor(scope);
	try {
		return await runInContext(current, fn);
	} catch (cause) {
		throw toTransportError(cause, current);
	} finally {
		if (!scope.retained) {
			releaseScope(scope);
		}
	}
}

export async function inSystemScope<T>(fn: () => T | Promise<T>): Promise<T> {
	const scope: Scope = { meta: {} };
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
