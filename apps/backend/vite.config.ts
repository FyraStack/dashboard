import { cloudflare } from '@cloudflare/vite-plugin';
import { sentryVitePlugin } from '@sentry/bundler-plugins/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, loadEnv } from 'vite';
import { devServer } from '../../dev/dev-server.ts';

function exposeHyperdriveLocalConnectionString(env: Record<string, string>) {
	const name = 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE';
	const connectionString = env[name];
	if (connectionString && !process.env[name]) {
		process.env[name] = connectionString;
	}
}

export default defineConfig(({ command, mode }) => {
	const env = loadEnv(mode, process.cwd(), '');
	exposeHyperdriveLocalConnectionString(env);
	const serving = command === 'serve';
	if (serving) {
		process.env.CLOUDFLARE_DEV_REGISTRY_PATH = devServer.registryPath;
	}

	return {
		server: { host: '127.0.0.1', port: devServer.backendPort, strictPort: true },
		plugins: [
			svelte(),
			cloudflare(
				serving
					? {
							configPath: 'wrangler.local.jsonc',
							config: (config) => ({ vars: { ...config.vars, ORIGIN: devServer.origin } })
						}
					: { configPath: 'wrangler.jsonc' }
			),
			sentryVitePlugin({
				disable: !env.SENTRY_AUTH_TOKEN,
				org: env.SENTRY_ORG,
				project: env.SENTRY_PROJECT,
				authToken: env.SENTRY_AUTH_TOKEN
			})
		]
	};
});
