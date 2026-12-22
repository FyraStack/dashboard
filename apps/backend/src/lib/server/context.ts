import { AsyncLocalStorage } from 'node:async_hooks';
import type { Session, User } from 'better-auth';
import type { Pool } from 'pg';
import type { RequestMeta } from 'stack-shared/request-meta';
import type { Database } from '#lib/server/db/index.js';

export type AppSession = Session & {
	activeOrganizationId?: string | null;
};

export type AppUser = User & { role?: string | null; isAdmin?: boolean };

export interface Locals {
	accessCache?: Map<string, Promise<unknown>>;
	backgroundTasks?: Promise<unknown>[];
	db?: Database;
	dbPool?: Pool;
}

export interface Principal {
	cookie: string;
	kind: 'session';
	session: AppSession;
	setCookie: string[];
	user: AppUser;
}

export interface Context {
	locals: Locals;
	meta: RequestMeta;
	principal?: Principal;
}

export interface Scope {
	meta: RequestMeta;
	retained?: boolean;
}

const storage = new AsyncLocalStorage<Context>();
const contextsByScope = new WeakMap<Scope, Context>();

export function currentContext(): Context | null {
	return storage.getStore() ?? null;
}

export function context(): Context {
	const current = currentContext();
	if (!current) {
		throw new Error('context() was called outside of inScope()');
	}
	return current;
}

export function contextFor(scope: Scope): Context {
	let current = contextsByScope.get(scope);
	if (!current) {
		current = { locals: {}, meta: scope.meta };
		contextsByScope.set(scope, current);
	}
	return current;
}

export function discardContext(scope: Scope): Context | undefined {
	const current = contextsByScope.get(scope);
	contextsByScope.delete(scope);
	return current;
}

export function runInContext<T>(current: Context, fn: () => T): T {
	return storage.run(current, fn);
}
