# Branchmark

A self-hosted Markdown workspace. Notes stay ordinary files in ordinary folders, every save is a Git commit, and AI clients can read and edit them through MCP.

**Status:** version 2.2. It has browsing, live preview editing, links between notes that work like Obsidian's, Mermaid diagrams, pictures and attachments, search, trash, history, a list of recent changes with undo, tags, templates and a daily note, several users, shared vaults, sign-in through an OpenID Connect provider, copies to a private Git repository, nightly backups and restore. AI clients can read, make small edits, and move or delete to the trash through MCP, if you let them.

## Quick start

You need Docker with Compose. You do not need Git: it is in the image.

**1. Get the files.** This makes a `branchmark` folder with everything the server needs.

```bash
mkdir -p branchmark && cd branchmark && mkdir -p vault state notes backup && curl -fsSLo compose.yaml https://raw.githubusercontent.com/apharp/branchmark/v2.3.2/compose.yaml && curl -fsSLo .env https://raw.githubusercontent.com/apharp/branchmark/v2.3.2/.env.example
```

**2. Edit `.env`.** Set these and leave the rest:

| Setting | Value |
| --- | --- |
| `BASE_URL` | The address you will open in the browser, such as `https://notes.example.com`. To try it on this computer only, `http://localhost:8080`. Any other address must be HTTPS, through [a proxy such as Caddy](docs/running.md#https-with-caddy). |
| `APP_UID`, `APP_GID` | The numbers that `id -u` and `id -g` print, so that Branchmark can write to the folders you just made. |
| `VERSION` | `2.3.2`, to stay on that version until you choose to upgrade. Empty means the newest. |

**3. Start it.**

```bash
docker compose up -d
```

**4. Open the address** and create your account. Unless the address is on localhost, it asks for a setup code, which is in `docker compose logs branchmark`.

**5. Choose your notes.** Start with an empty vault, or open notes you already have, as described next.

## Use notes you already have

Put each existing vault or folder of notes in its own folder inside `notes`:

```
branchmark/
  notes/      your existing notes go here
    Personal/
    Work/
  vault/      Branchmark's own vaults. Do not put notes here yourself
  state/      accounts, API tokens and search
  backup/     backups, nightly or made by hand
```

If your notes are already in one place on the server, you can set `NOTES_DIR` in `.env` to the folder that holds them instead of moving them, then run `docker compose up -d` again.

In the app, choose **Open notes I already have** and pick the folder. Only administrators can do this, and the first account is one. For another one later, use **Add a vault**. Nothing in the folder changes until you have seen what is in it and picked one of these:

| | Work on a copy (safest) | Use the folder itself |
| --- | --- | --- |
| Where edits go | A copy in `vault`. Your folder stays as it is, and the two are not kept in step. | Your real files. Other apps, such as Obsidian, can keep using them. |
| The folder has no Git repository | Branchmark makes one in the copy. | Branchmark adds one, as a hidden `.git` folder. |
| The folder is a Git repository | The copy starts a new history. The old one stays with the original. | Branchmark keeps the history and adds its commits to the branch that is checked out. |

Branchmark notices and records changes made by other programs. [Edit notes in other programs](docs/outside-edits.md) says how, and what waits for your decision.

### Do I need to set up Git first?

No. If the folder has no Git repository, Branchmark makes one when it opens the folder, and records the notes as they are then.

If the folder already is a Git repository and you want to use it as it is, it needs at least one commit and no uncommitted changes to files Git already tracks. It must also be the top folder of the repository, not a folder inside it. Some repository settings, such as credential helpers and Git LFS, are refused because they can run programs. The app names what is in the way, and you can still work on a copy.

Branchmark sends nothing to a Git server unless you [set up a copy in a private repository](docs/running.md#a-copy-in-a-private-git-repository).

## Documentation

- [Connect AI apps](docs/ai-apps.md): signing in or API tokens, for Claude Code, Claude, ChatGPT, Codex and the OpenAI API
- [Edit notes in other programs](docs/outside-edits.md): what happens to changes made in Obsidian, an editor or a sync tool
- [Running Branchmark](docs/running.md): HTTPS, users and sharing, single sign-on, Git copies, backup and restore, upgrades, recovery and known limits
- [Roadmap](docs/roadmap.md): ideas for the next version
- [Requirements](docs/architecture-v0.3.md) and [decisions](docs/decisions.md): how it was designed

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
| `docs/ai-apps.md` | Connecting AI apps |
| `docs/outside-edits.md` | How changes by other programs are handled |
| `docs/running.md` | Setup, backup, upgrade, recovery and limits |
| `docs/roadmap.md` | Ideas for the next version |
| `docs/architecture-v0.3.md` | Original requirements |
| `docs/decisions.md` | What changed since, and test results |
