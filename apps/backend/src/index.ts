import { WorkerEntrypoint } from 'cloudflare:workers';
import {
	instrumentDurableObjectWithSentry,
	instrumentWorkflowWithSentry,
	withSentry
} from '@sentry/cloudflare';
import { authBasePath } from 'stack-shared/auth';
import { type RequestMeta, requestMeta } from 'stack-shared/request-meta';
import { ipv6RoutesPath, isSerialConsolePath, isSupportAttachmentPath } from 'stack-shared/routes';
import { initAuth } from '#lib/server/auth.js';
import { authenticate, type Credential } from '#lib/server/authenticate.js';
import { proxmox } from '#lib/server/backends/index.js';
import { handleIpv6RoutesRequest } from '#lib/server/ipv6-routes.js';
import { runBilling, runMaintenance } from '#lib/server/jobs.js';
import { inScope, inSystemScope } from '#lib/server/scope.js';
import { rememberSentryClient, sentryOptions } from '#lib/server/sentry.js';
import { connectSerialConsole } from '#lib/server/serial-console.js';
import { SerialConsoleDurableObject } from '#lib/server/serial-console-session.js';
import { handleSupportAttachmentRequest } from '#lib/server/support-attachments.js';
import { VmDeletionWorkflow } from '#lib/server/vm-deletion.js';
import { VmProvisioningWorkflow } from '#lib/server/vm-provisioning.js';
import { Caller } from './rpc/caller.ts';
import { TwoFactorReset } from './rpc/two-factor-reset.ts';

export type { Account } from './rpc/account.ts';
export type { AdminAnnouncements } from './rpc/admin/announcements.ts';
export type { AdminBilling } from './rpc/admin/billing.ts';
export type { AdminEmails } from './rpc/admin/emails.ts';
export type { AdminImages } from './rpc/admin/images.ts';
export type { AdminIpam } from './rpc/admin/ipam.ts';
export type { AdminProjects } from './rpc/admin/projects.ts';
export type { AdminSupport } from './rpc/admin/support.ts';
export type { AdminUsers } from './rpc/admin/users.ts';
export type { AdminVmTypes } from './rpc/admin/vm-types.ts';
export type { AdminVms } from './rpc/admin/vms.ts';
export type { Admin } from './rpc/admin.ts';
export type { Caller } from './rpc/caller.ts';
export type { Project } from './rpc/project.ts';
export type { Projects } from './rpc/projects.ts';
export type { Support } from './rpc/support.ts';
export type { TwoFactorReset } from './rpc/two-factor-reset.ts';
export type { Vm } from './rpc/vm.ts';
export type { Volume } from './rpc/volume.ts';

// better-auth exposes a bunch of endpoints that anyone can call, even without going through our validation or cleanup
// this is obviously not good, so we'll whitelist endpoints that are known safe
// the more correct path would be better-auth hooks
const allowedAuthPaths = new Set(
	[
		'/sign-up/email',
		'/sign-in/email',
		'/sign-in/social',
		'/callback/github',
		'/sign-out',
		'/get-session',
		'/error',
		'/verify-email',
		'/request-password-reset',
		'/reset-password',
		'/update-user',
		'/two-factor/enable',
		'/two-factor/verify-totp',
		'/passkey/generate-authenticate-options',
		'/passkey/verify-authentication',
		'/passkey/generate-register-options',
		'/passkey/verify-registration',
		'/passkey/list-user-passkeys',
		'/passkey/delete-passkey',
		'/organization/set-active',
		'/organization/accept-invitation',
		'/organization/reject-invitation'
	].map((path) => authBasePath + path)
);

async function pingProxmox() {
	try {
		await proxmox().ping();
		return { ok: true as const };
	} catch {
		return { ok: false as const, message: 'PVE backend unavailable' };
	}
}

async function runJob(label: string, job: () => Promise<unknown>) {
	try {
		const result = await inSystemScope(job);
		console.log(`${label} ok: ${JSON.stringify(result)}`);
	} catch (cause) {
		console.error(`${label} failed`, cause);
		throw cause;
	}
}

class Api extends WorkerEntrypoint<Env> {
	fetch(request: Request) {
		const { pathname } = new URL(request.url);
		if (isSerialConsolePath(pathname)) {
			return connectSerialConsole(request);
		}
		if (isSupportAttachmentPath(pathname)) {
			return handleSupportAttachmentRequest(request);
		}
		if (pathname === ipv6RoutesPath) {
			return handleIpv6RoutesRequest(request);
		}
		if (!allowedAuthPaths.has(pathname)) {
			return new Response('Not found', { status: 404 });
		}

		return inScope({ meta: requestMeta(request) }, () => initAuth().handler(request));
	}

	async scheduled(_controller: ScheduledController) {
		const jobs = [runJob('maintenance', runMaintenance)];
		if (this.env.BILLING_DISABLED === 'true') {
			console.warn('billing skipped: BILLING_DISABLED is true');
		} else {
			jobs.push(runJob('billing', runBilling));
		}

		const failures = (await Promise.allSettled(jobs)).flatMap((result) =>
			result.status === 'rejected' ? [result.reason] : []
		);
		if (failures.length > 0) {
			throw new AggregateError(failures, `${failures.length} scheduled job(s) failed`);
		}
	}

	health() {
		return inSystemScope(pingProxmox);
	}

	async auth(credential: Credential, meta: RequestMeta) {
		rememberSentryClient();
		const scope = { meta, retained: true };
		await inScope(scope, () => authenticate(credential));
		return new Caller(scope);
	}

	twoFactorReset(cookie: string, meta: RequestMeta) {
		rememberSentryClient();
		return new TwoFactorReset({ meta }, cookie);
	}
}

export default withSentry(sentryOptions, Api);

export class VmDeletion extends instrumentWorkflowWithSentry(
	(env: Env) => sentryOptions(env) ?? {},
	VmDeletionWorkflow
) {}

export class VmProvisioning extends instrumentWorkflowWithSentry(
	(env: Env) => sentryOptions(env) ?? {},
	VmProvisioningWorkflow
) {}

export class SerialConsoleSession extends instrumentDurableObjectWithSentry(
	(env: Env) => sentryOptions(env) ?? {},
	SerialConsoleDurableObject
) {}

export type { Api };
