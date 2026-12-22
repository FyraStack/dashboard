import { waitUntil } from 'cloudflare:workers';
import { cronTriggersIntegration, getClient, Scope } from '@sentry/cloudflare';
import type { Context } from '#lib/server/context.js';

type SentryClient = NonNullable<ReturnType<typeof getClient>>;

const flushTimeoutMs = 2000;

let isolateClient: SentryClient | undefined;

export function sentryOptions(env: Env) {
	if (!env.SENTRY_DSN) {
		return;
	}

	return {
		dsn: env.SENTRY_DSN,
		tracesSampleRate: import.meta.env.DEV ? 1.0 : 0.1,
		environment: import.meta.env.DEV ? 'development' : 'production',
		initialScope: { tags: { service: 'backend' } },
		integrations: [
			cronTriggersIntegration({
				monitorSlug: () => ({ monitorSlug: 'backend-scheduled', checkinMargin: 5, maxRuntime: 15 })
			})
		]
	};
}

export function rememberSentryClient() {
	isolateClient ??= getClient();
}

export function captureSentryException(error: unknown, event: Context) {
	const client = getClient() ?? isolateClient;
	if (!client) {
		return;
	}

	const scope = new Scope();
	scope.setTag('service', 'backend');
	if (event.meta.url) {
		scope.setTag('url', event.meta.url);
	}
	if (event.principal) {
		scope.setUser({ id: event.principal.user.id });
	}
	if (event.principal?.session.activeOrganizationId) {
		scope.setTag('project_id', event.principal.session.activeOrganizationId);
	}

	client.captureException(error, { mechanism: { type: 'stack.rpc', handled: false } }, scope);
	waitUntil(Promise.resolve(client.flush(flushTimeoutMs)));
}
