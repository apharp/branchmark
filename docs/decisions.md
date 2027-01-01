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
| 6 | Each user chooses. Automatic saves after a minute without typing, on leaving a note, and at least every 10 minutes. Manual saves only when asked, and keeps a marked draft in the browser. Ctrl or Cmd+S always saves. One commit per save. | Andy's choice for version 2. Fewer history entries. |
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
| 17 | Live preview is our own small set of CodeMirror decorations, not Atomic Editor. Tables and diagrams are drawn whole, and show their Markdown when the cursor enters them. | Atomic Editor's table widget rewrote whole tables. Drawing over the text cannot change it. |
| 18 | Notes open in live preview, with Source and Read beside it. The app remembers the last view. *Proposed.* | It is the view for both reading and writing, as in the mock-up. |
| 19 | Added files go to `_attachments` at the top of the vault, as ordinary files with one commit each. Up to 25 MB, and only pictures, PDF, Office, text, audio, video and zip files. *Proposed.* | One place is easy to find and back up. Git keeps every version forever, so size matters. |
| 20 | Diagrams are drawn by Mermaid in the browser and shown as pictures. | A picture cannot run scripts, load anything or restyle the app, even if Mermaid has a flaw. |
| 21 | `[[Note]]` links follow Obsidian's rules, so they lead to the same note in both. They stay plain text in the file. Replaces the choice to show them as text. | Andy asked for them to work outside Branchmark too, December 30, 2026. |

| 22 | A backup is a folder of plain copies: each vault with its `.git`, its trash and unfinished changes, and the account database. It replaces the Git bundle in the plan. *Proposed.* | A bundle leaves out files Git does not track, empty folders and unfinished changes. Plain copies can be read without Branchmark. |
| 23 | Restore works only into empty folders, and puts vaults that were opened in place inside the vault folder. *Proposed.* | It can never replace notes. |
| 24 | Vaults are shared whole, for reading or editing. Only the owner shares, renames, removes, or sets up a Git copy. Administrators manage accounts and see each vault's owner and state, not its name or notes. *Details proposed.* | Andy asked for private and shared vaults with permissions. One Git history cannot hide a folder. |
| 25 | Web sign-in through a provider is plain OpenID Connect, not tied to Pocket ID. A person connects it from Settings after signing in with a password, which keeps working. Accounts are never made or matched by email. *Details proposed.* | Andy wants OAuth in general. Matching by email would let whoever controls the provider's addresses take an account. |
| 26 | Each vault can push to one private repository over SSH, with a deploy key of its own made on the server. It checks that the repository is private and empty, never forces, and never pulls. | Andy relies on Git for safekeeping. A key for one repository opens nothing else. |
| 27 | New API tokens last 90 days unless another time is chosen, and show when they were last used. *Proposed.* | A forgotten token stops by itself. |
| 28 | Removing a vault hides it and keeps its files. Its owner can put it back. *Proposed.* | Removing must never lose notes. |
| 29 | Nightly backups are not built. *Replaced by 37.* | Andy runs this in Docker with a Git copy. The backup command stays. |
| 30 | A move updates links in other notes, both `[[wiki]]` and Markdown ones, unless told not to. The move is one commit and the link updates are a second. *Details proposed.* | A pure move keeps a note's history easy to follow. |
| 31 | Notes that another program changed and Git does not hold yet are never rewritten for links. They are listed instead. *Proposed.* | The change could not be undone. |
| 32 | Undoing in Recent changes always adds a new commit. If later edits touch the same lines, it refuses. *Proposed.* | Nothing is ever lost by undoing. |
| 33 | Only a vault's owner can empty its trash. The dialog names files that are lost for good, and says what stays in Git. *Proposed.* | Files Git ignores exist only in the trash. |
| 34 | Each vault has a setting for outside edits, on by default. Off, nothing is checked every few seconds, and any outside change waits for a person. On again, waiting changes are recorded by the usual rules. *Details proposed.* | Andy asked for the setting. Waiting is safer than ignoring: no change is ever overwritten unseen. |
| 35 | Tags come from a note's text and its `tags` property, by Obsidian's rules. A note with `#project/house` also counts for `#project`. Capitals do not matter. Renaming a tag everywhere comes later. *Proposed.* | Listing changes nothing. Renaming would rewrite many notes at once. |
| 36 | Templates and daily notes use the folders and names from Obsidian's own settings in the vault, until its owner chooses others in Branchmark. Without either, the folders are `Templates` and `Daily`, and names are `YYYY-MM-DD`. "Today" is the day on the person's own device. *Proposed.* | Both programs then open the same daily note. The server's clock may be in another time zone. |
| 37 | The server can make a backup every night. An administrator turns it on in the app. It is off at first, keeps 7, and never deletes backups made by hand. Failures show as a notice to administrators. *Proposed.* | Backups fill a disk and hold everyone's notes, so a person should decide. |
| 38 | AI apps can create folders, move and delete only with a token that allows it, chosen apart from editing. Existing tokens do not get this. Deleting goes to the trash. A folder needs a dry run first, and one with more than 200 files is left to a person. *Proposed.* | A mistaken move or delete touches more than one note. Nobody agreed to it when the older tokens were made. |
| 39 | Branchmark itself runs the sign-in for AI apps (OAuth 2.1 with PKCE). A person signs in as usual, also through Pocket ID, and picks one vault, what the app may do and when it ends. API tokens stay. *Proposed.* | A provider does not know the vaults, so Branchmark has to ask anyway. No other service is needed. |
| 40 | An app is known by an https address that describes it (Client ID Metadata Document). Its answers may only go to that same site or to the person's own device. Apps cannot register themselves. *Proposed.* | The page can then name a site that really gets the access. Registration is open to anyone and is deprecated in MCP. Claude and ChatGPT do not need it. |
| 41 | Access tokens last an hour. A refresh token works once, and one that comes back more than a minute later ends the connection. So does going on with both answers when one was swapped twice within that minute. *Proposed.* | A stolen token is of little use, and theft shows. |
| 42 | AI apps can list recent changes, read a note's history and compare versions, also with read-only access. They can say why they change something, in one line of the commit named `Branchmark-Reason`. *Proposed.* Going back to an older version stayed with people until 43. | A new AI session can pick up where another stopped. Git knows who changed what, but not why. |
| 43 | AI apps that may edit can put a note back to an older version, as a new commit, and bring back a deleted one. They must send the note's present revision, which a dry run returns. AI apps can also list a note's headings and links. *Andy asked for these tools; details proposed.* | It does no more than editing and creating already allow, without sending a long note through the AI. Nothing is lost. |

## How backup works

- Each change to a vault holds `vault.lock` in its state folder, and a backup holds it while copying that vault. The system releases it if the process dies. A change waits up to a minute, then fails without changing anything.
- Every copied repository is checked with `git fsck`. A digest of all files is stored in `backup.json` and checked before a restore.
- A backup has a `.part` name until it is complete and on the disk.
- Sign-ins are not backed up. API tokens are.

## How moving, trash and history work

- A move, trash or restore is one rename on disk and at most one commit. The journal records it first, so an interrupted one is finished or undone at the next start.
- Items Git does not track move, or go to the trash, without a commit. Creating a folder makes no commit either.
- Moving or trashing a folder needs the revision from `inspect()`, which covers every file inside. If anything changed since the preview, nothing happens.
- Trash lists live in `/state/trash`, with copies of files Git does not hold. Tracked files come back from Git. Restoring never replaces anything, and checks the rebuilt item before showing it.
- Names that differ only by capitals or accents count as the same name, because Macs and Linux disagree about them.
- History follows moves that Branchmark recorded. For moves made elsewhere, Git guesses, and the entry is marked `guessed`.
- Folders that contain another Git repository cannot be moved or trashed.
- Emptying the trash removes exactly the items that were on screen. What Git holds stays in the history, and Recent changes can bring it back from there.

## How links and recent changes work

- `src/shared/wiki.ts` says how `[[links]]` are written, for the server, the reader and the editor. `links/names.ts` says where they lead. Both were compared with Obsidian 1.16.2.
- An exact path from the top of the vault wins. Then notes whose path ends that way, first those below the linking note's own folder, then the shortest path. Capitals and accents do not matter. When two are the same length, Branchmark takes the first in the alphabet, and Obsidian the first it loaded.
- Markdown links are always relative to the note, as in the Markdown standard. Obsidian also tries other places when that fails.
- Which note links to what is kept in memory. It is checked against the disk when something changes, and at least every 30 seconds when asked. Notes are read in a separate thread with a time limit. One that takes too long is listed under Broken links as not checked.
- A move changes only links that would otherwise lead elsewhere or nowhere. That includes the moved notes' own links, and links that the new name would take over. The new texts are stored in Git and written to the journal before the move, so an interruption at any point is finished later.
- Recent changes is Git's own log. A move and its link updates share a request ID and are shown as one.
- Undo moves an item back, restores or trashes it, or takes one edit out with `git merge-file`.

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
- Once an hour, a vault with over 2,000 loose Git files has them packed into one. No version is removed.
- Markdown structure is worked out in a separate thread and given up on after 10 seconds, because some text takes a parser minutes.

## How the web app works

- Vite builds `src/web` into `dist/web`. The server loads it into memory and serves it with a strict content security policy: no outside scripts, fonts or pictures.
- The editor sends changes, not whole notes, so untouched bytes and mixed line endings stay as they were. It saves 3 seconds after typing stops, on Ctrl/Cmd+S, and when leaving the note.
- Unsaved text is kept in the browser until the server has it, so it survives a lost connection or a closed tab. Signing out asks before deleting it.
- When a note changes elsewhere, an open note without edits updates itself. With edits, both texts are shown and the person picks one. The other stays in history or on disk until then.
- HTML in notes is shown as text. Pictures in the vault are shown, and pictures on other sites only as a link. Nothing in a note runs, and nothing loads from elsewhere.
- Renaming or moving updates links, and warns about any that it cannot update. Dragging an item onto a folder moves it at once, with Undo, unless some links cannot be updated or it holds more than 20 items.

## How live preview, diagrams and attachments work

- `src/web/live.tsx` only decorates. The editor's text is always the note's exact Markdown, so undo, copying and saving work the same in every view.
- Marks show where the cursor is, and nowhere while the editor is not in use. Nothing changes while a mouse button is held, or while a word is being composed, as in Japanese.
- Focus is tracked with the browser's own events. CodeMirror's `focusChangeEffect` is lost when another change follows within the same moment.
- Diagrams are limited to 20,000 characters and 500 lines between shapes, drawn one at a time, and kept for reuse. One that cannot be drawn shows why, and the rest of the note is not affected.
- The server checks an added file's name, size and type, and that a picture's or PDF's content matches its name. The same file added again is kept once. A different one with the same name gets a number.
- Files are served with a policy that stops anything in them from running, because an SVG opened on its own is a page. Only pictures open in the browser. The rest download.
- Files that other programs put in the vault are shown, but like other files that are not notes, they are not committed on their own.
- `FILE_TYPES` in `src/server/vault/files.ts` and the lists in `src/web/files.ts` must agree. A test checks it.

## Results from version 2.1

| Question | Result |
| --- | --- |
| Do links lead where Obsidian's do? | Yes. For 65 links from 6 notes, the answers were the same as in Obsidian 1.16.2. The one exception is chosen: Branchmark also accepts the two ways computers store an accented letter. |
| Can a move lose or half-change notes? | Not in tests that killed the server at 10 points while links were updated, or that changed a note at that moment. |
| Is it fast enough with 10,000 linked notes? | Yes. The first look at links took 1.1 s, backlinks 5 ms, or 160 ms right after a change, and a rename that updates a link 0.3 s. |
| Untested | Obsidian and Branchmark open on the same vault at the same time, Safari, Firefox and real phones. |

## Results from version 2.0

| Question | Result |
| --- | --- |
| Does everything still pass on the image? | Yes: the suite as an ordinary user and as root, the browser tests, HTTPS, backup and restore, and a full disk. |
| Does the Git copy work over real SSH? | Yes, from the hardened container to an OpenSSH server in another container, as a user the image has no name for. |
| Does single sign-on work? | Yes, against a test provider: connecting, signing in, and refusing accounts nobody connected. That one browser test does not run against the image. |
| Does it still upgrade an older account database? | Yes, in tests. Going back needs a backup. |
| Untested | A real Pocket ID server, and GitHub or Forgejo as the place for the copy. |

## Results from the release milestone

`npm run test:image` repeats these on the production image. The speeds are from an Apple M6, with the container limited to two cores and 1 GB of memory.

| Question | Result |
| --- | --- |
| Does a backup bring everything back? | Yes, in a clean container: notes, exact old versions, trash, files outside Git, accounts and API tokens (T11). Also when made while notes are being saved and moved. |
| Is it fast enough with 10,000 notes in six levels of folders? | Yes (T13). Searches took 1 ms and the first index 0.7 s, against a target of 500 ms for a typical search. A folder opened in 0.05 s, and a save took about 0.04 s. |
| Does a 100 KB note stay responsive? | Yes. It opened in 0.05 s, and a letter was drawn within 20 ms. |
| What is slow? | Opening 10,000 notes as a new vault takes 13 s. Packing afterwards held up one save for 1.4 s. A backup of them took 3 s outside the container. |
| What did the security review find? | Three kinds of note text or edits that could hold up the whole server, for minutes in the worst case. All now have limits and tests. Sign-in has a limited queue and small requests, slow requests end after 5 minutes, and npm is gone from the image. `npm audit` found nothing. |
| Does it work over HTTPS? | Yes, through a Caddy container with a test certificate: web app, live updates, MCP and sign-in limits for each visitor (T10, T12). |
| What happens when the disk is full? | Saves are refused, and saved notes stay whole (T09). |
| Does the whole suite pass on the image? | Yes, as an ordinary user and as root, and the browser tests too. The suite also passes on the Intel and AMD image, in emulation. |
| Untested | Andy's own proxy and server, hosted AI apps, Safari, Firefox, real phones and a real power cut. |

Mermaid stays at 12.4.1. It has no known flaws, and 13 is new.

## Results from the live preview milestone

| Question | Result |
| --- | --- |
| Does looking at a note change it? | No. A long note with mixed syntax and Windows line endings was the same, byte for byte, after every view (T02). |
| Does typing in live preview keep the exact Markdown? | Yes, including undo, copying, tasks and composed text (T03). |
| Can a diagram run or load anything? | Not in our tests with scripts, unsafe links, settings in the diagram that turn protection off, frames and outside pictures (T04). |
| How large can a note be? | In a 1 MB note, each key took about 20 ms on Andy's Mac. |
| Does adding a file survive being killed? | Yes, at all six points. The whole file is there or nothing is. |
| Untested | Safari, Firefox, real phones and a real Japanese or Chinese keyboard. |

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
