# Local Dev Stack

Postgres and a single-node Proxmox cluster in containers.

## One-time machine setup (Linux)

```sh
sudo dnf install podman podman-compose wireguard-tools
printf 'fs.inotify.max_user_instances=512\nfs.inotify.max_user_watches=1048576\n' | sudo tee /etc/sysctl.d/99-fyrastack-dev.conf && sudo sysctl --system
```

this is needed cause the proxmox node makes a lot of inotify instances.

`wireguard-tools` is needed to reach VM IPs from the host.

## usage

- `pnpm dev:up` starts everything, forms the cluster (`dev/pve/init-cluster.sh`) and writes `PROXMOX_TOKEN_SECRET` into `apps/backend/.env`. 
- `pnpm --filter stack-backend db:reset` wipes and reseeds the local database only.
- Worktrees share the main checkout's stack and `.env` (symlinked by `pnpm dev:up`); ports come from the worktree path, or `FYRA_DEV_PORT`. For schema work, replace the symlink with a copy pointing at its own database (`podman exec fyra-postgres createdb -U postgres <name>`).
- VM test IPs (`203.0.113.0/24`, `2001:db8:0:1::/64`, `2001:db8:100::/56`) from the host:
  `sudo wg-quick up dev/fyra-wg.conf` / `sudo wg-quick down dev/fyra-wg.conf`
- PVE web UI: `https://127.0.0.1:8006` (root / fyradev)
- Sent emails and traces: `http://127.0.0.1:5174/cdn-cgi/local/explorer`
- The backend reaches Proxmox over HTTP via `fyra-tls-proxy` (`127.0.0.1:18006`) because workerd can't skip verification of the self-signed certificate.

## fixture UI mode

`pnpm dev:ui` runs the dashboard alone with a fake admin session, project and VM (`ACCESSIBILITY_FIXTURES=1`). No containers needed, so it also works on macOS. Auth endpoints and attachments still need the backend.

## Caveats

- the full stack only works on linux.
- no guarantees on vm performance.
