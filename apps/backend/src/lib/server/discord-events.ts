import { env, waitUntil } from 'cloudflare:workers';

export const eventColors = {
	created: '#22c55e',
	deleted: '#ef4444'
} as const;

interface DiscordEvent {
	color: (typeof eventColors)[keyof typeof eventColors];
	fields: Record<string, string | null | undefined>;
	title: string;
}

function adminLink(section: 'projects' | 'users' | 'vms', id: string) {
	return `[\`${id}\`](${env.ORIGIN}/admin/${section}/${encodeURIComponent(id)})`;
}

export const adminUserLink = (id: string) => adminLink('users', id);
export const adminProjectLink = (id: string) => adminLink('projects', id);
export const adminVmLink = (id: string) => adminLink('vms', id);

async function postDiscordEvent(webhookUrl: string, event: DiscordEvent) {
	const fields = Object.entries(event.fields)
		.filter((entry): entry is [string, string] => Boolean(entry[1]))
		.map(([name, value]) => ({ name, value, inline: true }));
	const response = await fetch(webhookUrl, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			allowed_mentions: { parse: [] },
			embeds: [
				{
					title: event.title,
					color: Number.parseInt(event.color.slice(1), 16),
					fields,
					timestamp: new Date().toISOString()
				}
			]
		})
	});
	if (!response.ok) {
		throw new Error(`Discord webhook responded with ${response.status}`);
	}
}

export function announceDiscordEvent(event: DiscordEvent) {
	const webhookUrl = env.EVENTS_DISCORD_WEBHOOK_URL;
	if (!webhookUrl) {
		return;
	}

	waitUntil(
		postDiscordEvent(webhookUrl, event).catch((cause) =>
			console.warn(`Failed to post "${event.title}" to Discord`, cause)
		)
	);
}
