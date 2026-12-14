import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const checkoutRoot = resolve(import.meta.dirname, '..');

function isMainCheckout() {
	return statSync(join(checkoutRoot, '.git')).isDirectory();
}

function worktreePortBase() {
	const hash = Number.parseInt(
		createHash('sha256').update(checkoutRoot).digest('hex').slice(0, 4),
		16
	);
	return 6000 + (hash % 1000) * 2;
}

const portBase =
	Number(process.env.FYRA_DEV_PORT) || (isMainCheckout() ? 5173 : worktreePortBase());

export const devServer = {
	dashboardPort: portBase,
	backendPort: portBase + 1,
	origin: `http://localhost:${portBase}`,
	registryPath: join(checkoutRoot, '.wrangler', 'dev-registry')
};
