#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v podman >/dev/null; then
	echo "podman is not installed" >&2
	exit 1
fi
if [ ! -e /dev/kvm ]; then
	echo "/dev/kvm is missing; the Proxmox node needs KVM" >&2
	exit 1
fi

pnpm install --frozen-lockfile

main_checkout=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
env_file=apps/backend/.env
if [ ! -e "$env_file" ] && [ "$main_checkout" != "$PWD" ] && [ -f "$main_checkout/$env_file" ]; then
	ln -s "$main_checkout/$env_file" "$env_file"
	echo "linked $env_file from $main_checkout"
fi
if [ ! -f "$env_file" ]; then
	sed "s|^BETTER_AUTH_SECRET=.*|BETTER_AUTH_SECRET=\"$(openssl rand -hex 32)\"|" apps/backend/.env.example >"$env_file"
	if ! grep -qw avx512f /proc/cpuinfo; then
		sed -i 's|^PROXMOX_VM_CPU_TYPE=.*|PROXMOX_VM_CPU_TYPE="host"|' "$env_file"
	fi
	echo "created $env_file"
fi

podman compose -f "$main_checkout/dev/compose.yaml" up -d

deadline=$((SECONDS + 60))
until podman exec fyra-postgres pg_isready -U postgres -q; do
	if ((SECONDS >= deadline)); then
		echo "timed out waiting for postgres" >&2
		exit 1
	fi
	sleep 1
done

"$main_checkout/dev/pve/init-cluster.sh"

pnpm --filter stack-backend db:migrate
pnpm --filter stack-backend db:seed
