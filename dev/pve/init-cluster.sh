#!/usr/bin/env bash
set -euo pipefail

dev_dir="$(cd "$(dirname "$0")/.." && pwd)"
env_file="$dev_dir/../apps/backend/.env"
api_url=http://127.0.0.1:18006

if [ ! -f "$env_file" ]; then
	echo "$env_file is missing; run pnpm dev:up" >&2
	exit 1
fi

if [ "$(sysctl -n fs.inotify.max_user_instances)" -lt 512 ]; then
	echo "fs.inotify.max_user_instances is too low for the PVE node; fix with:" >&2
	echo "  printf 'fs.inotify.max_user_instances=512\nfs.inotify.max_user_watches=1048576\n' | sudo tee /etc/sysctl.d/99-fyrastack-dev.conf && sudo sysctl --system" >&2
	echo "then restart the stack: pnpm dev:down && pnpm dev:up" >&2
	exit 1
fi

wait_for() {
	local what=$1 timeout=$2
	shift 2
	local deadline=$((SECONDS + timeout))
	until "$@"; do
		if ((SECONDS >= deadline)); then
			echo "timed out after ${timeout}s waiting for $what" >&2
			exit 1
		fi
		sleep 3
	done
}

pve() {
	podman exec fyra-pve1 "$@"
}

pve_ready() {
	pve pvesh get /version >/dev/null 2>&1 &&
		pve test -f /etc/pve/priv/pve-root-ca.key &&
		pve systemctl is-active -q pveproxy
}

quorate() {
	pve pvesh get /cluster/status --output-format json 2>/dev/null |
		python3 -c '
import json, sys
try:
	c = [e for e in json.load(sys.stdin) if e.get("type") == "cluster"]
	sys.exit(0 if c and c[0].get("quorate") else 1)
except Exception:
	sys.exit(1)'
}

echo "waiting for pve1..."
wait_for "pve1 to finish booting" 300 pve_ready

if ! pve test -f /etc/pve/corosync.conf; then
	echo "creating cluster on pve1"
	pve pvecm create fyra
fi
wait_for "pve1 quorum" 120 quorate

pve sh -c 'mkdir -p /shared/stack/snippets && chmod -R 777 /shared/stack'
if ! pve pvesh get /storage/stack-volumes >/dev/null 2>&1; then
	pve pvesm add dir stack-volumes \
		--path /shared/stack --content images,iso,snippets,import --shared 1
fi

dev_image=Fedora-Cloud-Base-Generic-45-1.4.x86_64.qcow2
dev_image_sha256=50bdc5e70f6a24f540932d15411c1c6ae9fcfa40fb990d876d83c5cc823b2ad0
dev_image_path=/shared/stack/import/$dev_image
if ! pve test -f "$dev_image_path"; then
	echo "downloading $dev_image (once)"
	pve curl -fL --retry 3 -o "$dev_image_path.part" \
		"https://download.fedoraproject.org/pub/fedora/linux/releases/45/Cloud/x86_64/images/$dev_image"
	pve sh -c "echo '$dev_image_sha256  $dev_image_path.part' | sha256sum -c --quiet"
	pve mv "$dev_image_path.part" "$dev_image_path"
fi

if ! pve pvesh get /cluster/firewall/groups/stack-dev >/dev/null 2>&1; then
	pve pvesh create /cluster/firewall/groups --group stack-dev
fi

if ! pve pvesh get /pools/stack-tenants >/dev/null 2>&1; then
	pve pvesh create /pools --poolid stack-tenants
fi

sdn_peers=172.30.10.11,172.30.10.20
if pve pvesh get /cluster/sdn/zones/stack >/dev/null 2>&1; then
	pve pvesh set /cluster/sdn/zones/stack --peers "$sdn_peers"
else
	pve pvesh create /cluster/sdn/zones --zone stack --type vxlan --peers "$sdn_peers"
fi
if ! pve pvesh get /cluster/sdn/vnets/public >/dev/null 2>&1; then
	pve pvesh create /cluster/sdn/vnets --vnet public --zone stack --tag 100
fi
pve pvesh set /cluster/sdn
pve sh -c 'ifup vxlan_public 2>/dev/null; ifup public 2>/dev/null; true'

pve sh -c '
cat > /usr/local/lib/watchdog-mux-stub.py <<'"'"'EOF'"'"'
import os
import socket
import threading

path = "/run/watchdog-mux.sock"
try:
    os.unlink(path)
except FileNotFoundError:
    pass

srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
srv.bind(path)
srv.listen()

def drain(conn):
    while conn.recv(4096):
        pass

while True:
    conn, _ = srv.accept()
    threading.Thread(target=drain, args=(conn,), daemon=True).start()
EOF
cat > /etc/systemd/system/watchdog-mux-stub.service <<'"'"'EOF'"'"'
[Unit]
Description=watchdog-mux stub
Before=pve-ha-lrm.service pve-ha-crm.service

[Service]
ExecStart=/usr/bin/python3 /usr/local/lib/watchdog-mux-stub.py

[Install]
WantedBy=multi-user.target
EOF
systemctl mask --now watchdog-mux >/dev/null 2>&1
systemctl daemon-reload
systemctl enable --now watchdog-mux-stub >/dev/null 2>&1
systemctl restart pve-ha-crm pve-ha-lrm
'

gateway_ready() {
	podman exec fyra-gw test -f /data/host.conf 2>/dev/null
}
wait_for "gateway wireguard config" 120 gateway_ready
podman exec fyra-gw cat /data/host.conf >"$dev_dir/fyra-wg.conf"
chmod 600 "$dev_dir/fyra-wg.conf"

proxy_up() {
	curl -s -o /dev/null "$api_url/"
}
wait_for "tls proxy" 60 proxy_up

token_valid() {
	[ -n "$1" ] && curl -fs -o /dev/null -H "Authorization: PVEAPIToken=root@pam!stack=$1" "$api_url/api2/json/version"
}

current=$(sed -n 's/^PROXMOX_TOKEN_SECRET="\([^"]*\)".*/\1/p' "$env_file")
if token_valid "$current"; then
	echo "PROXMOX_TOKEN_SECRET in apps/backend/.env is still valid"
else
	pve pveum user token remove root@pam stack >/dev/null 2>&1 || true
	secret=$(pve pveum user token add root@pam stack --privsep 0 --output-format json |
		python3 -c 'import json,sys; print(json.load(sys.stdin)["value"])')
	if grep -q '^PROXMOX_TOKEN_SECRET=' "$env_file"; then
		sed -i "s|^PROXMOX_TOKEN_SECRET=.*|PROXMOX_TOKEN_SECRET=\"$secret\"|" "$env_file"
	else
		echo "PROXMOX_TOKEN_SECRET=\"$secret\"" >>"$env_file"
	fi
	echo "wrote a new PROXMOX_TOKEN_SECRET to apps/backend/.env"
fi

cat <<EOF

pve1 ready.

pve web ui: https://127.0.0.1:8006, user "root", password "fyradev"

reach VM test IPs from the host:
  sudo wg-quick up $dev_dir/fyra-wg.conf
EOF
