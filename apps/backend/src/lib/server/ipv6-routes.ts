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
	return digestsMatch(new Uint8Array(expected), new Uint8Array(provided));
}

function digestsMatch(expected: Uint8Array, provided: Uint8Array) {
	let difference = 0;
	for (const [index, byte] of expected.entries()) {
		// biome-ignore lint/suspicious/noBitwiseOperators: constant-time digest comparison must not short-circuit
		difference |= byte ^ (provided[index] ?? 0);
	}
	return difference === 0;
}

function groupByVm<T extends { associatedVmId: string }>(allocations: T[]) {
	const byVm = new Map<string, T[]>();
	for (const allocation of allocations) {
		const group = byVm.get(allocation.associatedVmId) ?? [];
		group.push(allocation);
		byVm.set(allocation.associatedVmId, group);
	}
	return byVm.values();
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

	const routes: Record<string, { via: string }> = {};
	for (const vmAllocations of groupByVm(allocations)) {
		const prefix = findIpv6PrefixAllocation(vmAllocations)?.prefix;
		const transit = findIpv6TransitAllocation(vmAllocations)?.address;
		if (prefix && transit) {
			routes[prefix] = { via: `${transit}/128` };
		}
	}
	return routes;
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
