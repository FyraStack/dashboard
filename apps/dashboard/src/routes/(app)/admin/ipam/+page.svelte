<script lang="ts">
	import { reverseDnsZoneForCidr } from 'stack-shared/ptr';
	import { toast } from 'svelte-sonner';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { confirmDestructive } from '#lib/confirm.svelte.js';
	import { dependencies } from '#lib/dependencies.js';
	import { runOptimistic } from '#lib/optimistic.js';
	import {
		createIpamPrefix,
		deleteIpamPrefix,
		getIpamPtrDefaultFormats,
		setIpamPrefixDisabled,
		updateIpamPrefix,
		updateIpamPtrDefaultFormats
	} from '#lib/remote/ipam.remote.js';
	import { getErrorMessage } from '#lib/utils.js';
	import { invalidate } from '$app/navigation';
	import Loader2 from '~icons/lucide/loader-2';
	import Plus from '~icons/lucide/plus';
	import AlertTriangle from '~icons/nucleo/alert-triangle';
	import Network from '~icons/nucleo/network';
	import Pencil from '~icons/nucleo/pencil';
	import Power from '~icons/nucleo/power';
	import Trash2 from '~icons/nucleo/trash';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type IpamPrefix = (typeof data.ipamPrefixes)[number];

	let prefixes = $derived<IpamPrefix[]>(data.ipamPrefixes);

	let dialogOpen = $state(false);
	let editing = $state<IpamPrefix | null>(null);
	let saving = $state(false);
	let formError = $state('');
	let fieldErrors = $state<{ whitelistStart?: string; whitelistEnd?: string }>({});
	let name = $state('');
	let cidr = $state('');
	let whitelistStart = $state('');
	let whitelistEnd = $state('');
	let gatewayAddress = $state('');
	let bunnyDnsZone = $state('');
	let disabled = $state(false);
	let ipv6UseTransitAddress = $state(false);

	let ptrDialogOpen = $state(false);
	let ptrLoading = $state(false);
	let ptrSaving = $state(false);
	let ptrError = $state('');
	let ptrFormatIpv4 = $state('');
	let ptrFormatIpv6 = $state('');

	const ipv4Count = $derived(prefixes.filter((prefix) => prefix.family === 'ipv4').length);
	const ipv6Count = $derived(prefixes.filter((prefix) => prefix.family === 'ipv6').length);
	const isIpv6Prefix = $derived(cidr.trim().includes(':'));

	function formatCount(value: string) {
		const parsed = BigInt(value);
		if (parsed < 1_000_000n) {
			return parsed.toString();
		}
		if (parsed < 1_000_000_000n) {
			return `${parsed / 1_000_000n}M`;
		}
		return `${parsed / 1_000_000_000n}B+`;
	}

	function allocationUnitLabel(prefix: IpamPrefix) {
		if (prefix.family !== 'ipv6') {
			return '/32 addresses';
		}
		return prefix.ipv6UseTransitAddress ? '/128 transit' : '/64 prefixes';
	}

	function openCreate() {
		editing = null;
		name = '';
		cidr = '';
		whitelistStart = '';
		whitelistEnd = '';
		gatewayAddress = '';
		bunnyDnsZone = '';
		disabled = false;
		ipv6UseTransitAddress = false;
		formError = '';
		fieldErrors = {};
		dialogOpen = true;
	}

	function openEdit(prefix: IpamPrefix) {
		editing = prefix;
		({ name, cidr, disabled, ipv6UseTransitAddress } = prefix);
		whitelistStart = prefix.whitelistStart ?? '';
		whitelistEnd = prefix.whitelistEnd ?? '';
		gatewayAddress = prefix.gatewayAddress ?? '';
		bunnyDnsZone = prefix.bunnyDnsZone ?? '';
		formError = '';
		fieldErrors = {};
		dialogOpen = true;
	}

	async function savePrefix() {
		if (!(name.trim() && cidr.trim() && (isIpv6Prefix || gatewayAddress.trim()))) {
			return;
		}

		saving = true;
		formError = '';
		fieldErrors = {};

		const payload = {
			name: name.trim(),
			cidr: cidr.trim(),
			whitelistStart: whitelistStart.trim(),
			whitelistEnd: whitelistEnd.trim(),
			gatewayAddress: isIpv6Prefix ? '' : gatewayAddress.trim(),
			bunnyDnsZone: bunnyDnsZone.trim(),
			disabled,
			ipv6UseTransitAddress: isIpv6Prefix && ipv6UseTransitAddress
		};

		try {
			const result = editing
				? await updateIpamPrefix({ prefixId: editing.id, ...payload })
				: await createIpamPrefix(payload);
			if (!result.ok) {
				fieldErrors = { [result.error.field]: result.error.message };
				return;
			}
			dialogOpen = false;
			await invalidate(dependencies.admin.ipamPrefixes);
		} catch (err) {
			formError = getErrorMessage(err, 'Failed to save prefix');
		} finally {
			saving = false;
		}
	}

	async function togglePrefix(prefix: IpamPrefix) {
		const nextDisabled = !prefix.disabled;
		try {
			await runOptimistic({
				apply: () => {
					const previous = prefixes;
					prefixes = prefixes.map((item) =>
						item.id === prefix.id ? { ...item, disabled: nextDisabled } : item
					);
					return () => {
						prefixes = previous;
					};
				},
				commit: () => setIpamPrefixDisabled({ prefixId: prefix.id, disabled: nextDisabled }),
				invalidates: [dependencies.admin.ipamPrefixes]
			});
		} catch (err) {
			toast.error(getErrorMessage(err, 'Failed to update prefix'));
		}
	}

	function autoFillBunnyZone() {
		const generated = reverseDnsZoneForCidr(cidr.trim());
		if (generated) {
			bunnyDnsZone = generated;
		}
	}

	async function openPtrDefaults() {
		ptrError = '';
		ptrDialogOpen = true;
		ptrLoading = true;
		try {
			const defaultsQuery = getIpamPtrDefaultFormats();
			await defaultsQuery.refresh();
			const defaults = await defaultsQuery;
			ptrFormatIpv4 = defaults.defaultPtrFormatIpv4;
			ptrFormatIpv6 = defaults.defaultPtrFormatIpv6;
		} catch (err) {
			ptrError = getErrorMessage(err, 'Failed to load PTR defaults');
		} finally {
			ptrLoading = false;
		}
	}

	async function savePtrDefaults() {
		ptrSaving = true;
		ptrError = '';
		try {
			await updateIpamPtrDefaultFormats({
				defaultPtrFormatIpv4: ptrFormatIpv4.trim(),
				defaultPtrFormatIpv6: ptrFormatIpv6.trim()
			});
			ptrDialogOpen = false;
			toast.success('Default PTR formats saved');
		} catch (err) {
			ptrError = getErrorMessage(err, 'Failed to save PTR defaults');
		} finally {
			ptrSaving = false;
		}
	}

	async function removePrefix(prefix: IpamPrefix) {
		const ok = await confirmDestructive({
			title: 'Delete prefix',
			description: `Any live allocations from ${prefix.name} (${prefix.cidr}) may be orphaned. This cannot be undone.`,
			confirmWord: prefix.name,
			confirmLabel: 'Delete prefix'
		});
		if (!ok) {
			return;
		}
		try {
			await deleteIpamPrefix({ prefixId: prefix.id });
			await invalidate(dependencies.admin.ipamPrefixes);
		} catch (err) {
			toast.error(getErrorMessage(err, 'Failed to delete prefix'));
		}
	}
</script>

<div class="flex-1 overflow-auto">
	<div class="flex items-center gap-4 border-b border-border/60 px-5 py-3">
		<div class="flex items-center gap-2 text-xs text-muted-foreground">
			<span class="text-muted-foreground">IPv4</span>
			<span class="font-medium text-foreground">{ipv4Count}</span>
		</div>
		<div class="flex items-center gap-2 text-xs text-muted-foreground">
			<span class="text-muted-foreground">IPv6</span>
			<span class="font-medium text-foreground">{ipv6Count}</span>
		</div>
		<div class="ml-auto flex items-center gap-2">
			<Button variant="outline" size="sm" class="h-7 gap-1.5 text-xs" onclick={openPtrDefaults}>
				Default PTR Format
			</Button>
			<Button size="sm" class="h-7 gap-1.5 text-xs" onclick={openCreate}>
				<Plus class="h-3 w-3" />
				Add Prefix
			</Button>
		</div>
	</div>

	{#if prefixes.length === 0}
		<div class="flex flex-col items-center justify-center py-20 text-muted-foreground">
			<Network class="mb-3 h-6 w-6" />
			<p class="text-xs">No IPAM prefixes configured</p>
			<Button variant="outline" size="sm" class="mt-3 gap-1.5 text-xs" onclick={openCreate}>
				<Plus class="h-3 w-3" />
				Add Prefix
			</Button>
		</div>
	{:else}
		<table class="w-full whitespace-nowrap">
			<thead>
				<tr class="border-b border-border">
					<th class="px-5 py-3 text-left text-xs font-medium text-muted-foreground">Name</th>
					<th class="px-5 py-3 text-left text-xs font-medium text-muted-foreground">Prefix</th>
					<th class="px-5 py-3 text-left text-xs font-medium text-muted-foreground">Family</th>
					<th class="px-5 py-3 text-left text-xs font-medium text-muted-foreground">Gateway</th>
					<th class="px-5 py-3 text-left text-xs font-medium text-muted-foreground">Mode</th>
					<th class="px-5 py-3 text-left text-xs font-medium text-muted-foreground">DNS Zone</th>
					<th class="px-5 py-3 text-left text-xs font-medium text-muted-foreground">Available</th>
					<th class="px-5 py-3 text-right text-xs font-medium text-muted-foreground">Actions</th>
				</tr>
			</thead>
			<tbody class="divide-y divide-border/50">
				{#each prefixes as prefix (prefix.id)}
					<tr class="transition-colors hover:bg-muted/20">
						<td class="px-5 py-3">
							<div class="flex items-center gap-2">
								<span class="text-sm font-medium text-foreground">{prefix.name}</span>
								{#if prefix.disabled}
									<Badge variant="secondary" class="text-[10px]">Disabled</Badge>
								{/if}
							</div>
						</td>
						<td class="px-5 py-3 font-mono text-xs text-muted-foreground">{prefix.cidr}</td>
						<td class="px-5 py-3">
							<Badge variant="secondary" class="text-[10px]">{prefix.family}</Badge>
						</td>
						<td class="px-5 py-3 font-mono text-xs text-muted-foreground">
							{prefix.gatewayAddress ?? '-'}
						</td>
						<td class="px-5 py-3">
							<Badge variant="outline" class="text-[10px]">
								{allocationUnitLabel(prefix)}
							</Badge>
						</td>
						<td class="px-5 py-3 font-mono text-xs text-muted-foreground">
							{prefix.bunnyDnsZone ?? '-'}
						</td>
						<td class="px-5 py-3 text-sm text-muted-foreground">
							<span class="tabular-nums">{formatCount(prefix.available)}</span>
							<span class="text-muted-foreground"> / {formatCount(prefix.capacity)}</span>
						</td>

						<td class="px-5 py-3 text-right">
							<div class="flex items-center justify-end gap-1">
								<Button
									variant="ghost"
									size="sm"
									class="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
									onclick={() => togglePrefix(prefix)}
									aria-label={prefix.disabled ? 'Enable prefix' : 'Disable prefix'}
								>
									<Power class="h-3 w-3" />
								</Button>
								<Button
									variant="ghost"
									size="sm"
									class="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
									onclick={() => openEdit(prefix)}
									aria-label="Edit prefix"
								>
									<Pencil class="h-3 w-3" />
								</Button>
								<Button
									variant="ghost"
									size="sm"
									class="h-7 w-7 p-0 text-red-400 hover:text-red-300"
									onclick={() => removePrefix(prefix)}
									aria-label="Delete prefix"
								>
									<Trash2 class="h-3 w-3" />
								</Button>
							</div>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</div>

<Dialog.Root bind:open={dialogOpen}>
	<Dialog.Content class="border-border bg-background sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{editing ? 'Edit Prefix' : 'Add Prefix'}</Dialog.Title>
			<Dialog.Description>Global IPAM allocation source.</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-4 py-4">
			{#if formError}
				<div
					class="flex items-center gap-2 border border-red-700 bg-red-950 px-3 py-2 text-sm text-red-400"
				>
					<AlertTriangle class="size-4 shrink-0" />{formError}
				</div>
			{/if}
			<div class="grid gap-2">
				<Label for="ipam-name">Name</Label>
				<Input id="ipam-name" bind:value={name} placeholder="Public v4 pool" />
			</div>
			<div class="grid gap-2">
				<Label for="ipam-cidr">Prefix</Label>
				<Input id="ipam-cidr" bind:value={cidr} placeholder="203.0.113.0/24" />
			</div>
			{#if !isIpv6Prefix}
				<div class="grid gap-2">
					<Label for="ipam-gateway-address">Gateway Address</Label>
					<Input id="ipam-gateway-address" bind:value={gatewayAddress} placeholder="203.0.113.1" />
				</div>
			{/if}
			<div class="grid gap-2">
				<Label for="ipam-bunny-zone">Bunny DNS Zone</Label>
				<div class="flex items-center gap-2">
					<Input
						id="ipam-bunny-zone"
						bind:value={bunnyDnsZone}
						placeholder="252.155.23.in-addr.arpa"
						class="flex-1"
					/>
					<Button
						variant="outline"
						size="sm"
						class="h-9 px-3 text-xs"
						disabled={!cidr.trim()}
						onclick={autoFillBunnyZone}
					>
						Auto
					</Button>
				</div>
				<p class="text-xs text-muted-foreground">
					Reverse DNS zone in Bunny.net for this block. Leave empty to disable PTR records.
				</p>
			</div>
			<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
				<div class="grid gap-2">
					<Label for="ipam-whitelist-start">Whitelist Start</Label>
					<Input
						id="ipam-whitelist-start"
						bind:value={whitelistStart}
						placeholder="optional"
						aria-invalid={fieldErrors.whitelistStart ? true : undefined}
						aria-describedby={fieldErrors.whitelistStart ? 'ipam-whitelist-start-error' : undefined}
					/>
					{#if fieldErrors.whitelistStart}
						<p id="ipam-whitelist-start-error" class="text-xs text-red-400">
							{fieldErrors.whitelistStart}
						</p>
					{/if}
				</div>
				<div class="grid gap-2">
					<Label for="ipam-whitelist-end">Whitelist End</Label>
					<Input
						id="ipam-whitelist-end"
						bind:value={whitelistEnd}
						placeholder="optional"
						aria-invalid={fieldErrors.whitelistEnd ? true : undefined}
						aria-describedby={fieldErrors.whitelistEnd ? 'ipam-whitelist-end-error' : undefined}
					/>
					{#if fieldErrors.whitelistEnd}
						<p id="ipam-whitelist-end-error" class="text-xs text-red-400">
							{fieldErrors.whitelistEnd}
						</p>
					{/if}
				</div>
			</div>
			{#if isIpv6Prefix}
				<label class="flex items-start gap-2 text-sm text-muted-foreground">
					<input
						type="checkbox"
						bind:checked={ipv6UseTransitAddress}
						class="mt-0.5 accent-red-500"
					/>
					<span>
						Use this IPv6 block for /128 transit addresses
						<span class="block text-xs text-muted-foreground"
							>Leave unchecked to allocate /64 prefixes.</span
						>
					</span>
				</label>
			{/if}

			<label class="flex items-center gap-2 text-sm text-muted-foreground">
				<input type="checkbox" bind:checked={disabled} class="accent-red-500" />
				Disabled
			</label>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (dialogOpen = false)} disabled={saving}
				>Cancel</Button
			>
			<Button
				onclick={savePrefix}
				disabled={saving ||
					!name.trim() ||
					!cidr.trim() ||
					!(isIpv6Prefix || gatewayAddress.trim())}
			>
				{#if saving}
					<Loader2 class="mr-2 h-3 w-3 animate-spin" />
				{/if}
				Save
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={ptrDialogOpen}>
	<Dialog.Content class="border-border bg-background sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>Default PTR Format</Dialog.Title>
			<Dialog.Description>
				Applied automatically when a server is created. Ignored for blocks without a Bunny DNS zone,
				or when the format is empty.
			</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-4 py-4">
			{#if ptrError}
				<div
					class="flex items-center gap-2 border border-red-700 bg-red-950 px-3 py-2 text-sm text-red-400"
				>
					<AlertTriangle class="size-4 shrink-0" />{ptrError}
				</div>
			{/if}
			<div class="grid gap-2">
				<Label for="ipam-ptr-ipv4">IPv4 Format</Label>
				<Input
					id="ipam-ptr-ipv4"
					bind:value={ptrFormatIpv4}
					placeholder="ip-{'{octet1}'}-{'{octet2}'}-{'{octet3}'}-{'{octet4}'}.fyra.zone"
					disabled={ptrLoading}
				/>
				<p class="text-xs text-muted-foreground">
					Placeholders: <span class="font-mono">{'{octet1}'}</span> through
					<span class="font-mono">{'{octet4}'}</span>
				</p>
			</div>
			<div class="grid gap-2">
				<Label for="ipam-ptr-ipv6">IPv6 Format</Label>
				<Input
					id="ipam-ptr-ipv6"
					bind:value={ptrFormatIpv6}
					placeholder="ip-{'{group7}'}-{'{group8}'}.fyra.zone"
					disabled={ptrLoading}
				/>
				<p class="text-xs text-muted-foreground">
					Placeholders: <span class="font-mono">{'{group1}'}</span> through
					<span class="font-mono">{'{group8}'}</span>
					(expanded hextets)
				</p>
			</div>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (ptrDialogOpen = false)} disabled={ptrSaving}>
				Cancel
			</Button>
			<Button onclick={savePtrDefaults} disabled={ptrSaving || ptrLoading}>
				{#if ptrSaving}
					<Loader2 class="mr-2 h-3 w-3 animate-spin" />
				{/if}
				Save
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
