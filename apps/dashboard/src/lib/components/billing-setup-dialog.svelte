<script lang="ts">
	import { projectBillingPath } from 'stack-shared/routes';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { openBillingPortal, setupProjectBillingPayment } from '#lib/remote/billing.remote.js';
	import { getErrorMessage } from '#lib/utils.js';
	import Loader2 from '~icons/lucide/loader-2';
	import CreditCard from '~icons/nucleo/credit-card';
	import Info from '~icons/nucleo/info';
	import ShieldAlert from '~icons/nucleo/shield-alert';

	let {
		open = $bindable(false),
		projectId,
		billingReady = false,
		canManageBilling = false,
		blockedResource = 'resources',
		returnTo = projectBillingPath(projectId)
	}: {
		open?: boolean;
		projectId: string;
		billingReady?: boolean;
		canManageBilling?: boolean;
		blockedResource?: string;
		returnTo?: string;
	} = $props();

	let loading = $state(false);
	let actionError = $state('');
	let discountCode = $state('');
	let discountCodeError = $state('');

	const title = $derived(billingReady ? 'Manage billing' : 'Set up billing');
	const description = $derived(
		billingReady
			? 'Manage payment methods, invoices, and project billing settings.'
			: `This project needs a payment method before ${blockedResource} can be created.`
	);
	const primaryLabel = $derived(billingReady ? 'Open billing portal' : 'Add payment method');

	async function handlePrimaryAction() {
		if (!projectId || loading || !canManageBilling) {
			return;
		}

		loading = true;
		actionError = '';
		discountCodeError = '';
		try {
			if (billingReady) {
				const { url } = await openBillingPortal({ projectId });
				window.location.href = url;
				return;
			}

			const code = discountCode.trim();
			const result = await setupProjectBillingPayment({
				projectId,
				returnTo,
				...(code ? { discountCode: code } : {})
			});
			if (!result.ok) {
				discountCodeError = result.error.message;
				loading = false;
				return;
			}
			window.location.href = result.value.url;
		} catch (err) {
			actionError = getErrorMessage(err, 'Billing could not be opened. Try again.');
			loading = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="border-border bg-background text-foreground sm:max-w-lg">
		<Dialog.Header>
			<div
				class="mb-2 flex size-10 items-center justify-center rounded-lg border border-border bg-background"
			>
				{#if canManageBilling}
					<CreditCard class="size-5 text-red-300" />
				{:else}
					<ShieldAlert class="size-5 text-amber-300" />
				{/if}
			</div>
			<Dialog.Title>{canManageBilling ? title : 'Billing setup required'}</Dialog.Title>
			<Dialog.Description class="text-muted-foreground">
				{#if canManageBilling}
					{description}
				{:else}
					A project owner must set up billing before servers can be created.
				{/if}
			</Dialog.Description>
		</Dialog.Header>

		{#if !billingReady}
			<div class="flex gap-3 rounded-lg border border-border/80 bg-background/60 p-4">
				<Info class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<p class="text-sm text-muted-foreground">
					This payment method is used for this project only. You can change it from Billing anytime.
				</p>
			</div>

			{#if canManageBilling}
				<div class="space-y-1.5">
					<Label for="billing-discount-code" class="text-sm text-muted-foreground">
						Discount code <span class="text-muted-foreground">(optional)</span>
					</Label>
					<Input
						id="billing-discount-code"
						bind:value={discountCode}
						placeholder="Enter code"
						autocomplete="off"
						spellcheck={false}
						disabled={loading}
						aria-invalid={discountCodeError ? true : undefined}
						aria-describedby={discountCodeError ? 'billing-discount-code-error' : undefined}
						oninput={() => (discountCodeError = '')}
						class="border-border bg-background text-foreground placeholder:text-muted-foreground"
					/>
					{#if discountCodeError}
						<p id="billing-discount-code-error" class="text-sm text-red-600 dark:text-red-300">
							{discountCodeError}
						</p>
					{/if}
				</div>
			{/if}
		{/if}

		{#if actionError}
			<div
				class="rounded-md border border-red-300 bg-red-100 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300"
			>
				{actionError}
			</div>
		{/if}

		<Dialog.Footer>
			<Button variant="outline" size="sm" onclick={() => (open = false)}>
				{canManageBilling ? 'Not now' : 'Close'}
			</Button>
			{#if canManageBilling}
				<Button size="sm" onclick={handlePrimaryAction} disabled={loading}>
					{#if loading}
						<Loader2 class="size-3.5 animate-spin" />
					{/if}
					{primaryLabel}
				</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
