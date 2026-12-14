# Stack Dashboard

## Usage (dev)

1. `pnpm dev:up`: installs deps, starts Postgres and a Proxmox node, creates `apps/backend/.env`, migrates and seeds
2. `pnpm dev` (backend on 5174, dashboard on 5173; both must be running). In a git worktree, `pnpm dev:up` links the main checkout's `.env` and `pnpm dev` picks its own ports, so worktrees run side by side.
3. Log in as `admin@fyrastack.test` or `member@fyrastack.test`, password `fyradev123`

`pnpm dev:ui` runs only the dashboard against fixture data. `pnpm dev:down` stops the stack; `pnpm dev:reset` also deletes its volumes.

Details, one-time machine setup, and caveats: [dev/README.md](dev/README.md)

## Deploying

Production deploys only from CI on push to `main` (`.github/workflows/deploy.yml`): it builds, migrates, deploys `stack-backend`, then `stack-dashboard` (the dashboard's service binding needs the backend to exist first). Preview deploys are disabled until preview has its own database and Proxmox.

### optional secrets (`apps/backend/.env`)

- Autumn (billing)
- GitHub OAuth
- Cloudflare email key
- Bunny.net API key
