# Decisions

`architecture-v0.3.md` is the baseline. Where this file differs, this file wins.
Master plan: https://claude.ai/artifact/1DRdDbMZ1EkfrguWidmdAf
Interface mock-up: https://claude.ai/artifact/NgLF3NMiLR2pnqGkdcLp1E

## Changes to v0.3

| # | Decision | Why |
| --- | --- | --- |
| 1 | The browser sends CodeMirror change sets. The server applies them to the original bytes. | CodeMirror turns every line ending into LF, so saving its whole buffer rewrites untouched lines. |
| 2 | Build the commit, record it in the journal, swap the file, then advance the branch. | Most Git failures happen before the note changes, and recovery cannot create a second commit. |
| 3 | Every Git command ignores attributes, hooks and outside configuration. Repositories with unknown settings are refused. | Low-level Git commands can still run content filters. |
| 4 | Trashing a folder moves files Git does not track to `/state/trash`. | Git cannot restore them. |
| 5 | `replace_section` refuses to drop child sections unless `include_subsections` is true. | One careless edit could erase them. |
| 6 | Autosave waits 3 seconds, still one commit per save. History groups saves by session. *Proposed; Andy has not confirmed the interval.* | 800 ms makes history hard to read. |
| 7 | MCP uses SDK v2 with per-request, stateless serving. | The 2026-07-28 specification retired the `initialize` handshake. The same endpoint still serves older clients. |
| 8 | Version 1's MCP server accepts app-issued API tokens only and has five tools: list, search, read, create, edit. Web login is covered by 10. | Andy's choice, December 30, 2026. Hosted AI apps can come later through a bridge. |
| 9 | Development happens in a local Git repository. GitHub is optional later. | Andy's choice, December 30, 2026. |
| 10 | Version 1 supports multiple users, who sign in to the web app with a local username and password. Pocket ID or another OAuth/OIDC provider moves to version 2. Replaces the Pocket ID login and single-owner assumption in v0.3. | Andy's choice, December 30, 2026. |
| 11 | Passwords are stored only as salted Argon2id hashes in the state folder, never in the vault, Git, the compose file or logs. An administrator sets or resets them with a server command that uses a hidden prompt. Login code stays separate from the rest of the app, so version 2 can add a provider. *Proposed; Andy has not confirmed the details.* | Keeps credentials away from notes, history, search and MCP. |
| 12 | Vaults are private by default: each has one owner, and a user can own several. Shared vaults come later, by giving a vault more members. Replaces the single-vault assumption in v0.3. | Andy's choice, December 30, 2026. There will be one user at first, who may want frontier and local models to reach different sets of documents. |
| 13 | Version 1 includes the groundwork for 12: a vault membership list with read or edit access, permanent user and vault IDs, a vault named and access checked on every request, API tokens tied to one user and one vault, and separate note and state folders per vault. The web app can switch between a user's vaults. Access applies to whole vaults, not folders. *Proposed; Andy asked for a recommendation.* | Hard to add later. A vault shares one Git history, so hiding one folder is not reliable. |
| 14 | Changes made by other programs are recorded automatically once a file has been unchanged for 10 seconds, as commits marked "outside". Deletions, and more than 20 changes at once, wait for a person. Replaces the rule in v0.3 §5.2 and T08 that every outside change needs approval. | Andy's choice, December 30, 2026. Approving every edit blocks each note until someone acts. Recorded changes can still be compared and undone. |

| 15 | The first account is created on a first-run page and becomes the administrator. Unless the address is on localhost, the page needs a setup code from the server's log. Replaces the typed command in 11 for the first user. *Proposed; Andy has not confirmed the setup code.* | Andy does not want to type commands. The code stops a stranger from claiming a new public server first. |
| 16 | An administrator can open an existing folder as a vault, only from the places listed in `OPEN_FROM`. The app shows what it found, then either copies the folder (the default) or uses it in place. *Proposed.* | Real notes are touched only after a clear choice. |

## How moving, trash and history work

- A move, trash or restore is one rename on disk and at most one commit. The journal records it first, so an interrupted one is finished or undone at the next start.
- Items Git does not track move, or go to the trash, without a commit. Creating a folder makes no commit either.
- Moving or trashing a folder needs the revision from `inspect()`, which covers every file inside. If anything changed since the preview, nothing happens.
- Trash lists live in `/state/trash`, with copies of files Git does not hold. Tracked files come back from Git. Restoring never replaces anything, and checks the rebuilt item before showing it.
- Names that differ only by capitals or accents count as the same name, because Macs and Linux disagree about them.
- History follows moves that Branchmark recorded. For moves made elsewhere, Git guesses, and the entry is marked `guessed`.
- Folders that contain another Git repository cannot be moved or trashed.
- Not built yet: emptying the trash.

## How outside changes work

- `Vaults.watch()` checks every open vault every 5 seconds. The server opens every vault and starts it.
- A scan compares names and content with the last commit. Changed or added notes and changed tracked files are recorded without touching the files. Ignored files, new files that are not notes, and other repositories inside the vault are left alone.
- The same content under a new name is recorded as a rename. If several notes match, it is not guessed: the new notes are recorded and the missing ones wait as deletions.
- Deletions, batches over 20, and changes to hidden tracked files wait for `acceptOutside()`, which records exactly what was reviewed. `undoOutsideDeletion()` puts a deleted file back. A tracked file replaced by a link can only be fixed on disk.
- Nothing is recorded while another Git tool is partway through a merge, rebase or similar.
- A changed note still refuses saves (`REPO_DIRTY`) until its outside change is recorded.

## How the server works

- One process serves sign-in, the web API and MCP. It runs the TypeScript in `src/server` directly. It refuses to start with missing or unsafe settings, or when another server uses the same state folder.
- `src/server/http/session.ts` is the only file that knows how people sign in. A session lasts 30 days, or until sign-out, a password change or the user being disabled. *Proposed; Andy has not confirmed the length.*
- Changes need an `Origin` header that matches `BASE_URL`, so other sites cannot use someone's session. Every request must also name a known host.
- API tokens work only at `/mcp`, and sessions only at `/api`. A read-only token is not offered the two writing tools, and `Vaults.open()` would refuse it anyway.
- `edit_note` takes one flat set of fields, because several AI services refuse tools that offer a choice between shapes. Its section operations are checked afterwards: content that would alter another heading, such as an unclosed code block, is refused.
- A heading path may leave out the headings above it when only one section fits. A full path from the outermost heading always wins.
- Notes over 2 MB are listed, moved and kept in history, but not opened, edited or searched inside.
- The search index is `search.sqlite` in each vault's state folder. It holds note text, can be deleted at any time, and is compared with the disk at least every 30 seconds while someone searches.
- Live change notices carry paths and revisions, never content. A browser must reload what it shows after connecting, because earlier notices are not replayed.
- Not built yet: attachments, and scheduled packing of Git files.

## How the web app works

- Vite builds `src/web` into `dist/web`. The server loads it into memory and serves it with a strict content security policy: no outside scripts, fonts or pictures.
- The editor sends changes, not whole notes, so untouched bytes and mixed line endings stay as they were. It saves 3 seconds after typing stops, on Ctrl/Cmd+S, and when leaving the note.
- Unsaved text is kept in the browser until the server has it, so it survives a lost connection or a closed tab. Signing out asks before deleting it.
- When a note changes elsewhere, an open note without edits updates itself. With edits, both texts are shown and the person picks one. The other stays in history or on disk until then.
- HTML in notes is shown as text, and pictures as a label. Nothing in a note runs or loads.
- Renaming or moving warns about links that will stop working. It does not rewrite them.
- Not built yet: live preview, Mermaid, pictures and attachments, wiki links, drag and drop, emptying the trash, removing a vault, and managing users or passwords in the app.

## Results from the web app milestone

| Question | Result |
| --- | --- |
| Do the main tasks work in a real browser? | Yes, 11 tests in Chromium, including a phone-sized window. Safari and Firefox are untested. |
| Does an AI edit show up in an open note, and can it be undone? | Yes. It appears by itself and can be restored from History. |
| How long does opening 10,000 notes take? | About 6 seconds, copied or in place, on Andy's Mac. |
| Untested | Andy's real notes, HTTPS through Andy's own proxy, and real phones. |

## Results from the server milestone

| Question | Result |
| --- | --- |
| Can an AI change one line of a 5,000-word note? | Yes, with a real MCP client. One line changed, in one commit, with every other byte the same. |
| How fast is search? | On Andy's Mac with 10,000 short notes: 0.4 s for the first index, under 10 ms for a search, about 50 ms after a folder move. |
| Does it run in Docker? | Yes, as an ordinary user with a read-only system. Notes, users and search survive a restart. |
| Untested | HTTPS through Andy's own proxy, and AI apps other than the MCP test clients. |

## Results from the first milestone

| Question | Result |
| --- | --- |
| Do untouched bytes survive an edit? | Yes. 5,000 random edits matched CodeMirror, including mixed line endings and emoji. |
| Does a save survive being killed? | Yes, at six points for both new and existing notes. Each restart left the old or the new note whole, with one commit at most. |
| Can a hostile repository run code? | Not in our tests of hooks, a content filter and a filesystem monitor. |
| Do MCP clients connect with a token? | Yes: Claude Code 2.1.358, the current SDK client and a 2025-era SDK client. Gemini CLI is untested. |
| Is Mermaid safe to embed? | Version 12.4.1 with strict security, HTML labels off and DOMPurify: no script ran and nothing was fetched. Flowchart, sequence and class diagrams render. |
| Can we use Atomic Editor 0.6.2? | Only in part. Typing and undo were exact, but editing one table cell rewrote the whole table and dropped its column alignment. Do not use its table widget. |

## Rules for contributors

- Requests reach a vault only through `Vaults.open()`, which checks access every time. For an API token, pass its whole grant, never just its user ID.
- Only `Vault` changes files in a vault, through its journal. Never call `git add` or `git commit` on a vault.
- Git 2.41 or newer is required, for `--attr-source`.
- Error messages must not contain absolute paths or note content.
- Never commit a real vault to this repository.
