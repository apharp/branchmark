# Branchmark

A self-hosted Markdown workspace. Notes stay ordinary files in ordinary folders, every save is a Git commit, and AI clients can read and edit them through MCP.

**Status:** version 2.1. It has browsing, live preview editing, links between notes that work like Obsidian's, Mermaid diagrams, pictures and attachments, search, trash, history, a list of recent changes with undo, several users, shared vaults, sign-in through an OpenID Connect provider, copies to a private Git repository, backup and restore. AI clients can read and make small edits through MCP.

## Run

You need Docker and an HTTPS address. To try it on one computer, use `BASE_URL=http://localhost:8080`.

1. Copy `.env.example` to `.env` and fill it in. Create the vault, state, notes and backup folders, owned by the user you named.
2. Start it with `docker compose up -d`. Add `--build` to build it from the source instead of downloading the image.
3. Open the address in a browser and create your account. Unless the address is on localhost, it asks for the setup code that `docker compose logs branchmark` shows.
4. Start an empty vault, or open a folder of notes from the notes folder. The app shows what is in it first, and works on a copy unless you say otherwise.

[docs/running.md](docs/running.md) covers the HTTPS proxy, AI apps, users and sharing, single sign-on, Git copies, backup and restore, upgrades, recovery and known limits.

## Develop

You need Node.js 26.15.1 or newer and Git 2.41 or newer.

```bash
npm ci
npx playwright install chromium   # once, for the browser tests
npm run check                     # types, all tests, the web app's build and browser tests
npm run speed                     # times 10,000 notes and a 100 KB note
npm run test:image                # builds the image and runs every release test on it. Needs Docker
```

To run it without Docker, use `npm run build`, then `npm start` with `VAULT_ROOT`, `STATE_ROOT` and `BASE_URL` set. `OPEN_FROM` lists the folders whose notes the app may open.

Tests create temporary vaults and never touch your notes.

## Layout

| Path | Purpose |
| --- | --- |
| `src/server/auth/` | Users, passwords, single sign-on, vault access, API tokens |
| `src/server/vault/` | Creating and opening vaults, saving, folders, moving, trash, history, crash recovery, path checks. `remote.ts` sends copies to another Git server |
| `src/server/git/` | Locked-down Git commands |
| `src/server/edits/` | Applying browser and AI edits to original bytes |
| `src/server/links/` | Finding links, where they lead, and what a move must change |
| `src/server/search/` | Full-text search |
| `src/server/http/` | Web server, sign-in, the web app's API, live changes |
| `src/server/mcp/` | MCP server and its five tools |
| `src/web/` | The web app (React, CodeMirror and Mermaid). `live.tsx` is live preview |
| `src/shared/` | How `[[links]]` are written, for the server and the web app |
| `tests/browser/` | Tests of the built app in a real browser |
| `tests/release/` | Tests of the production image, and the speed check |
| `src/server/main.ts`, `admin.ts`, `backup.ts` | Starting the server, managing users, backup and restore |
| `docs/running.md` | Setup, backup, upgrade, recovery and limits |
| `docs/architecture-v0.3.md` | Original requirements |
| `docs/decisions.md` | What changed since, and test results |
