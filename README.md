# Branchmark

A self-hosted Markdown workspace. Notes stay ordinary files in ordinary folders, every save is a Git commit, and AI clients can read and edit them through MCP.

**Status:** the server works and is tested: sign-in, private vaults, search, history, a web API and an MCP server that lets AI clients read and make small edits. There is no app to open in a browser yet.

## Run

You need Docker and an HTTPS address, such as one served by Caddy. To try it on one computer, use `BASE_URL=http://localhost:8080`.

1. Copy `.env.example` to `.env` and fill it in. Create the vault and state folders, owned by the user you named.
2. Start it with `docker compose up -d --build`.
3. Add yourself with `docker compose exec branchmark node src/server/admin.ts add-user <username>`. It asks for a password without showing it. Run it without arguments to see the other commands.

With Caddy in another container, put both on one Docker network and proxy to `branchmark:8080`. Set `TRUSTED_PROXIES` to Caddy's address.

AI clients connect to `https://<your address>/mcp` with an API token in an `Authorization: Bearer` header. Each token opens one vault, either read-only or with editing.

Back up both folders, including the hidden `.git` folder in each vault.

## Develop

You need Node.js 26.15.1 or newer and Git 2.41 or newer.

```bash
npm ci
npm run check   # types and all tests
```

Tests create temporary vaults and never touch your notes.

## Layout

| Path | Purpose |
| --- | --- |
| `src/server/auth/` | Users, passwords, vault access, API tokens |
| `src/server/vault/` | Creating and opening vaults, saving, folders, moving, trash, history, crash recovery, path checks |
| `src/server/git/` | Locked-down Git commands |
| `src/server/edits/` | Applying browser and AI edits to original bytes |
| `src/server/search/` | Full-text search |
| `src/server/http/` | Web server, sign-in, the web app's API, live changes |
| `src/server/mcp/` | MCP server and its five tools |
| `src/server/main.ts`, `admin.ts` | Starting the server, managing users |
| `docs/architecture-v0.3.md` | Original requirements |
| `docs/decisions.md` | What changed since, and test results |
