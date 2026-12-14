import { eq } from 'drizzle-orm';
import type { StackError } from 'stack-shared/errors';
import { err, ok, type Result, unwrapOrThrow } from 'stack-shared/result';
import { initDrizzle } from '#lib/server/db/index.js';
import { projectBillingCustomers } from '#lib/server/db/schema.js';
import { errorMessage } from '#lib/server/errors.js';
import { HttpError } from '#lib/server/http.js';
import { autumnStatus, createAutumnClient, defaultPlanId, isBillingConfigured } from './autumn.ts';
import { isProjectBillingExempt } from './exemption.ts';

type BillingStatus =
	| 'active'
	| 'not_setup'
	| 'failed'
	| 'past_due'
	| 'payment_required'
	| 'provider_unavailable';

export function isBillingUsable(status: BillingStatus) {
	return status === 'active' || status === 'provider_unavailable';
}

function isActiveSubscription(subscription: {
	status?: string | null;
	pastDue?: boolean | null;
	expiresAt?: number | null;
}) {
	return (
		subscription.status === 'active' &&
		!subscription.pastDue &&
		(!subscription.expiresAt || subscription.expiresAt > Date.now())
	);
}

async function computeProjectBillingStatus(projectId: string): Promise<BillingStatus> {
	if (!isBillingConfigured()) {
		return 'active';
	}

	const db = initDrizzle();
	const localCustomer = await db.query.projectBillingCustomers.findFirst({
		where: eq(projectBillingCustomers.projectId, projectId)
	});

	if (!localCustomer) {
		return 'not_setup';
	}

	if (localCustomer.syncStatus === 'failed') {
		return 'failed';
	}

	const planId = defaultPlanId();
	if (!planId) {
		return 'active';
	}

	try {
		const autumnCustomer = await createAutumnClient().customers.get({ customerId: projectId });
		const subscription = autumnCustomer.subscriptions.find((item) => item.planId === planId);

		if (subscription?.pastDue) {
			return 'past_due';
		}

		return subscription && isActiveSubscription(subscription) ? 'active' : 'payment_required';
	} catch (cause) {
		const statusCode = autumnStatus(cause);
		if (statusCode === 404) {
			return 'not_setup';
		}

		console.warn(`Failed to read billing status for project ${projectId}`, errorMessage(cause));
		return statusCode === null || statusCode >= 500 ? 'provider_unavailable' : 'failed';
	}
}

const BILLING_STATUS_TTL_MS = 60_000;
const billingStatusCache = new Map<string, { status: BillingStatus; expiresAt: number }>();

export function invalidateProjectBillingStatus(projectId: string) {
	billingStatusCache.delete(projectId);
}

export async function getProjectBillingStatus(
	projectId: string,
	options: { live?: boolean } = {}
): Promise<BillingStatus> {
	const now = Date.now();
	if (!options.live) {
		const cached = billingStatusCache.get(projectId);
		if (cached && now < cached.expiresAt) {
			return cached.status;
		}
	}

	const status = await computeProjectBillingStatus(projectId);
	billingStatusCache.set(projectId, { status, expiresAt: now + BILLING_STATUS_TTL_MS });
	return status;
}

export type BillingInactiveError = StackError<'billing_inactive'>;

export async function checkProjectBillingActive(
	projectId: string
): Promise<Result<{ billingExempt: boolean }, BillingInactiveError>> {
	const billingExempt = await isProjectBillingExempt(projectId);
	if (
		!(billingExempt || isBillingUsable(await getProjectBillingStatus(projectId, { live: true })))
	) {
		return err({
			code: 'billing_inactive',
			message: 'This project does not have active billing.'
		});
	}

	return ok({ billingExempt });
}

export async function requireProjectBillingActive(projectId: string) {
	return unwrapOrThrow(
		await checkProjectBillingActive(projectId),
		(e) => new HttpError(402, e.message)
	);
}
