import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { initDrizzle } from '#lib/server/db/index.js';
import { ipamAllocations } from '#lib/server/db/schema.js';
import { findIpv6PrefixAllocation, findIpv6TransitAllocation } from '#lib/server/ipam.js';
import { inSystemScope } from '#lib/server/scope.js';

const BEARER_PREFIX = 'Bearer ';

function sha256(value: string) {
	return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
}

async function hasValidSecret(request: Request) {
	const secret = env.IPV6_ROUTES_SECRET;
	const authorization = request.headers.get('authorization');
	if (!(secret && authorization?.startsWith(BEARER_PREFIX))) {
		return false;
	}

	const [expected, provided] = await Promise.all([
		sha256(secret),
		sha256(authorization.slice(BEARER_PREFIX.length))
	]);
	return crypto.subtle.timingSafeEqual(expected, provided);
}

async function listIpv6Routes() {
	const allocations = await initDrizzle()
		.select({
			associatedVmId: ipamAllocations.associatedVmId,
			family: ipamAllocations.family,
			address: ipamAllocations.address,
			prefix: ipamAllocations.prefix
		})
		.from(ipamAllocations)
		.where(eq(ipamAllocations.family, 'ipv6'));

	const allocationsByVm = Map.groupBy(allocations, (allocation) => allocation.associatedVmId);

	return Object.fromEntries(
		[...allocationsByVm.values()].flatMap((vmAllocations) => {
			const prefix = findIpv6PrefixAllocation(vmAllocations)?.prefix;
			const transit = findIpv6TransitAllocation(vmAllocations)?.address;
			return prefix && transit ? [[prefix, { via: `${transit}/128` }]] : [];
		})
	);
}

export async function handleIpv6RoutesRequest(request: Request) {
	if (request.method !== 'GET') {
		return new Response('Method not allowed', { status: 405 });
	}
	if (!(await hasValidSecret(request))) {
		return new Response('Not found', { status: 404 });
	}

	return Response.json(await inSystemScope(listIpv6Routes), {
		headers: { 'cache-control': 'no-store' }
	});
}
