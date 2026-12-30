<!-- Andy's original document, December 30, 2026, unedited. decisions.md records what has changed since. -->

Markdown Workspace — Product & Technical Architecture
Version: 0.3 · Draft for implementation (Git and hierarchical navigation included)
Date: December 30, 2026
Audience: An AI coding agent or developer implementing a self-hosted personal knowledge workspace
Working name: Markdown Workspace (placeholder; branding and visual specification pending)
1. Product vision
Build a lightweight, self-hosted, AI-first knowledge base that is equally pleasant to use directly in a browser and through an MCP client. It should combine the most useful aspects of a filesystem-based Markdown vault, a well-organized documentation browser, and an integrated Markdown editor without becoming a general-purpose CMS.

The owner will use it for personal notes, technical documentation, project plans, creative writing and story bibles. ChatGPT, Claude, Gemini, local models and other MCP clients should be able to discover, read, create and make precise edits to those documents. The same documents should remain independently readable and editable in standard Markdown tools.

The fundamental promise is the application manages files, not a proprietary database of documents. If the application disappears, the owner still has an ordinary, organized folder of Markdown files.
1.1 Why build it
- Existing tools can display Markdown well while providing a poor authoring interface or a flat list of files.
- Some MCP integrations require regenerating an entire note for even a one-line change, risking data loss and wasting tokens.
- A separate frontend and MCP backend can drift into separate sources of truth or require awkward synchronization.
- The owner already operates a self-hosted Docker environment, Caddy reverse proxies and Pocket ID; installation and maintenance should fit that workflow.
1.2 Priorities, in order
1. Preserve documents and prevent silent data loss.
2. Make a real, deeply nested folder tree and intuitive drill-down navigation the primary way to browse and manage content; folders are organizational containers, not documents.
3. Provide a comfortable live Markdown editing experience and rich reading view, including Mermaid.
4. Offer reliable, selective MCP edits using exactly the same document service as the browser.
5. Keep installation, backups and future maintenance simple.
2. Scope
Capability	MVP (required unless otherwise stated)	Later / optional
Storage	Real Markdown files and directories in a mounted vault; local attachments	Multiple vaults in one instance, import wizard
Navigation	Arbitrary nested folder tree, collapsible nodes, folder drill-down / immediate-child browsing, search, breadcrumbs, document outline; distinct folder and document types	Saved searches, backlinks graph, favorites
Editing	Source, live preview and reading modes; autosave, shortcuts, formatting, conflict handling	Collaborative real-time editing, advanced table UI
Rendering	CommonMark, GFM, syntax highlighting, images, relative links, Mermaid	Math, callouts, transclusion, wiki-link indexing
MCP	Integrated remote MCP server, tree/list, search, partial reads, create, patch, move, trash	Multi-file atomic edits, semantic search, resources/prompts
Safety	Conditional writes, atomic file replacement, automatic Git commit on every changed save, history/diff/restore, recoverable deletion and audit metadata	Optional private Git remote synchronization, richer permission policies
Auth	Private deployment, authenticated UI and MCP; remote OAuth interoperability gate	Multi-user sharing, per-folder ACL editor
Deployment	One container, bind-mounted data, health check, simple configuration	Public publishing as a separately secured feature
Non-goals: Recreating any existing product's interface, building an Obsidian plugin marketplace, supporting arbitrary plugin execution, a proprietary rich-text format, account billing, or running a local LLM/embedding service as a requirement.

The initial deployment is single-owner, single-vault and may have several simultaneous browser sessions and MCP clients. Design boundaries so a second instance can use a different vault and independent credentials immediately; do not introduce multi-tenant complexity in the MVP.
3. Architecture decisions
3.1 Data ownership
- The vault directory is the source of truth. Actual folder names and nesting define the tree. A folder is a directory only; it has no editable Markdown body. A document is a leaf file only, never a parent container. No automatic index.md, folder note, or hidden page content is required to represent a folder.
- Files are UTF-8 Markdown (accept UTF-8 BOM and preserve existing line endings; report unsupported encodings without rewriting). Preserve unknown syntax, frontmatter, custom fields, comments and untouched bytes.
- No mandatory note IDs, generated metadata, HTML conversions or proprietary markup in user files.
- SQLite is useful for a rebuildable full-text index, not for canonical note bodies. Git is the canonical version history of the vault. Operational data such as preferences, pending-operation journal, deletion metadata and audit records lives separately from the vault; do not maintain a second permanent note-snapshot store.
- Save the same Markdown source that the user sees in source mode. Never silently deserialize Markdown into HTML or a rich-text document and reserialize it on unrelated edits.
3.2 Recommended implementation stack
Layer	Default choice	Rationale
Runtime	Node.js LTS + TypeScript	One language across server, API contracts and frontend
HTTP service	Fastify	Small API surface; serves built frontend, REST and MCP; prove SDK integration in a spike
Frontend	React + Vite, accessible components, CSS design tokens	Build a responsive, original documentation workspace
Markdown editor	CodeMirror 6 with Markdown/Lezer parsing, highlighting and custom live-preview decorations	Source is the editing model; build visual presentation on top of it
Reading renderer	remark/rehype pipeline (GFM, strict sanitization, syntax highlighting)	Shared documented Markdown dialect; deterministic preview
Diagrams	Mermaid, client-side and lazy-loaded	Render fenced Mermaid blocks locally; no external diagram service
Search	SQLite FTS5 with lexical ranking and contextual snippets	No vector database or external inference required
Version control	Git CLI installed in the application container; one local repository per vault	Every changed save becomes a commit; history, diff, deletion recovery and restore without a bespoke snapshot engine
MCP	Official TypeScript MCP SDK, Streamable HTTP	Standards-based remote tool access
Validation	Zod or equivalent typed schemas	Shared contracts and strict validation for REST/MCP
Testing	Vitest and Playwright, temporary filesystem fixtures	Unit, integration and browser acceptance tests
Deployment	Multi-stage Docker build + Docker Compose	Single application service and mounted data; no separate DB server
Use compatible, stable, pinned versions at implementation time; do not assume the latest SDK API signatures from this document. If the MCP SDK's recommended HTTP framework integration makes Fastify impractical, substitute a supported lightweight HTTP framework without changing the architecture.

Editor trade-off: Milkdown/ProseMirror or another Markdown-centric rich editor may provide more complete visual editing quickly, but conversion/serialization needs round-trip fidelity tests. Prefer CodeMirror for the source-preserving default; only adopt an AST-based visual editor if it demonstrably preserves unsupported Markdown, YAML, indentation and unrelated text. Live preview is a feature to implement and test, not something CodeMirror automatically supplies.
3.3 Runtime topology
```mermaid
flowchart TD
    Browser["Browser: tree, editor, preview"]
    Client["MCP clients: AI assistants"]
    Browser -->|"HTTPS /api; change events"| Proxy["Caddy / HTTPS"]
    Client -->|"HTTPS /mcp"| Proxy
    Proxy --> Web["Web API + UI authentication"]
    Proxy --> MCP["Embedded MCP server + token validation"]
    Web --> Core["Shared vault service"]
    MCP --> Core
    Core --> Vault["/vault: Markdown files + attachments"]
    Core --> Git["/vault/.git: commit history"]
    Core --> Journal["/state: pending writes, trash metadata, audit"]
    Core --> Index["/state: SQLite search index"]
    Watch["Filesystem watcher + reconciliation"] --> Core
    Vault -. external changes .-> Watch
    Core --> Events["Change notifications"]
    Events --> Web
```
The HTTP API and MCP transport are adapters to the same service. Neither independently writes files. Do not implement editing by having MCP call the browser UI, nor by running an independent note database.
3.4 Suggested source layout
src/
  server/
    vault/         # path resolution, read/write, locks, tree, file events
    edits/         # pure patch and section functions, Markdown ranges
    git/            # commit, history, diff, restore, repo checks
    journal/        # crash recovery, deletion metadata, audit
    search/        # index, reconciliation, query
    auth/          # session and MCP token verification
    http/          # browser API routes
    mcp/           # SDK, tool schemas, adapter
  web/
    workspace/     # shell, tree, document tabs, breadcrumbs, outline
    editor/        # CodeMirror integration, live preview, draft state
    renderer/      # Markdown, Mermaid, attachments, link resolution
    search/        # global search / command palette
  shared/          # types, validation, errors, supported Markdown dialect
tests/
  fixtures/
  unit/
  integration/
  e2e/
Dockerfile
compose.yaml
README.md
.env.example
4. User experience
Use Notion as a functional reference for intuitive hierarchical navigation, clear drill-down, a persistent sidebar and an uncluttered reading/authoring workspace, not as a visual reproduction or a page-as-folder data model. The owner will supply a visual mockup; final colors, proportions, iconography and typography remain open. The product should be visually distinct and original, with a calm documentation-oriented layout. Keep primary controls discoverable and avoid an administration/data-table experience.
4.1 Workspace shell
Tentative desktop layout:
+--------------------------------------------------------------------------+
| Workspace                    Search / Ctrl+K              Settings       |
+-------------------------+------------------------------------------------+
| FILES        +  ...     | Projects / The Sacred Divide / Story Bible     |
| v Projects              | Story Bible        [Live] [Source] [Read] ...   |
|   v The Sacred Divide   |------------------------------------------------|
|     > Characters        |                                                |
|       Story Bible.md    |   # The Sacred Divide                          |
|       Timeline.md       |                                                |
|   > Homelab             |   Formatted, directly editable Markdown        |
| > Personal              |   with diagrams and inline images              |
| > Work                  |                                                |
|                         |                        Optional document outline|
+-------------------------+------------------------------------------------+
- Left sidebar: resizable, collapsible, persistent folder tree; main panel: the selected folder’s immediate contents or the selected document’s editor/reading view; optional right-side document outline toggled on demand.
- Real nested folder nodes, not a flat result list with folder labels. No fixed depth. Use indentation, subtle hierarchy guides, separate folder/file icons and clear selected-folder/document states. Folders are branches; documents are leaves and never have expand/collapse chevrons. Empty folders are valid and visible.
- Lazy-load children or virtualize the tree for large vaults; retain expansions, scroll position and selected file across reloads. Keyboard navigation and accessible focus states are required.
- Folder context actions: new note, new folder, rename, move, trash. File actions: rename, move, duplicate, trash, copy relative path, open history. Drag-and-drop move, with confirmation for large subtree moves; keyboard/menu equivalent required.
- Folder names and filenames with spaces and Unicode are supported. Duplicate basenames in different directories are valid. Display friendly names while retaining real paths.
- Breadcrumbs reflect the full current location from vault root to selected folder or document. Click any ancestor to drill back up; browser Back/Forward must follow the navigation history.
- Two distinct actions on a folder row: clicking its chevron expands/collapses its nested nodes without navigating away from the current document, while clicking its name selects the folder and displays its immediate child folders and documents in the main panel. The selected folder and its ancestors are visibly indicated; navigating by another route expands the required ancestors.
- Folder view: show a simple, well-spaced list of immediate children (folders first, then documents, alphabetically within each group by default); allow clicking a subfolder to drill down or a document to open it. Show the folder name, breadcrumb, and relevant new-folder/new-document actions; an empty folder has a useful empty state. Do not render an editable body, a blank page, a recursive flat file listing or an administrative table for a folder. Creation targets the selected folder by default.
- A directory and a document of the same friendly display name may coexist (e.g., Projects/ and Projects.md); preserve the distinct on-disk paths and kinds. Folder browsing must not create, edit, or commit any Markdown file implicitly.
Example drill-down:
Workspace
  Projects/                       ← select to browse immediate children
    The Sacred Divide/            ← select to drill down another level
      Characters/                 ← folder, no editable content
        Protagonist.md            ← document, opens editor
        Supporting Cast.md
      Story Bible.md
      Timeline.md
  Homelab/
    Proxmox/
      Backup Strategy.md
When Characters/ is selected, the main pane shows Protagonist.md and Supporting Cast.md with a Workspace / Projects / The Sacred Divide / Characters breadcrumb. When Protagonist.md is selected, the main pane displays that document. The sidebar remains available in both cases.
- Search opens a results overlay with matching path and context; selecting a result opens the document and expands its ancestors. Document outline follows headings and navigates to them.
- Responsive layout: collapse the sidebar into a drawer on narrow screens. Light/dark/system themes; comfortable readable text width and keyboard-first interaction.
- MVP: a single active document with browser history; multiple persistent document tabs may be added after core workflow works.
4.2 Editing and rendering
Three modes, with one underlying Markdown buffer:
1. Live preview (default): inline headings, emphasis, task lists, links and code styled immediately as syntax is completed. Markdown control characters hide where appropriate when the cursor is outside the relevant span and reappear when editing that span. Fenced blocks for Mermaid and selected non-text elements can use preview widgets; focusing the block reveals the editable source.
2. Source: complete raw Markdown with syntax highlighting and no hiding or automatic normalization. Every document must be editable in this mode even if it uses unfamiliar extensions.
3. Reading: polished, read-only rendered content. Render headings, tables, lists, code, attachments, links and Mermaid with consistent typography.
This is an Obsidian-like interaction concept, not a requirement to clone its UI. The user should see formatted text as they type, not have to switch repeatedly between edit and preview. A split-pane source/preview mode is a useful fallback, not a substitute for live preview.

Live preview implementation guidance:
- Start with a stable editable plain-text buffer and editor transactions. Use syntax-aware mark decorations for heading and inline styles, and replacement decorations only for delimiters that can safely be hidden.
- Reveal source around active cursor and selection, including during keyboard navigation, paste and IME composition. Avoid rebuilding the editor on each keystroke.
- Use asynchronous, debounced widgets for diagrams/images. Do not make rendered DOM content the canonical document.
- Preserve GFM tables, fenced code, nested lists, links, YAML frontmatter and unknown syntax. Visual tables can initially use a preview widget or source editing rather than shipping a fragile rich table editor.
- Toolbar and keyboard shortcuts for bold, italic, headings, links, code, list and task list; apply edits to the underlying text, with undo/redo and find/replace within a note. Paste images into local attachments, inserting a relative Markdown image link. Plain-text paste must preserve content.
- Autosave after approximately 800 ms of inactivity (configurable; a longer interval reduces commit noise). Every changed, successfully completed autosave or manual save creates exactly one Git commit; do not commit each keystroke or unchanged saves. One in-flight write per note, queued changes after acknowledgement. Manual save via Ctrl/Cmd+S. UI distinguishes saving, saved and committed, saved but commit pending, offline/error, and conflict.
- Persist unsaved drafts locally, scoped to the authenticated user's vault and document, with base revision. Clear only after acknowledged save or explicit discard; logout offers to clear local drafts. Warn before navigating away if a write is still pending. Treat sensitive notes on shared browsers appropriately.
4.3 Mermaid
Render standard fenced blocks in both reading and live-preview modes. Example:
```mermaid
flowchart LR
    A[Draft] --> B[Review]
    B --> C[Publish]
```
Requirements:
- Render on the client from the exact fence contents; never replace source with SVG.
- Theme-aware, debounced rendering on valid input; click/focus a preview to edit the source, optionally expand large diagrams into a viewer.
- Invalid/partial syntax shows a small error with available diagnostics and leaves the note editable and savable.
- Use Mermaid's restrictive security configuration, prohibit note-controlled unsafe configuration/callbacks, sanitize diagram output and restrict links and resource use. Block remote fetching by default. Limit input size and rendering work; isolate rendering errors from the editor.
- Support at least flowcharts, sequence diagrams and class diagrams at launch; validate further chart types supported by the pinned Mermaid version.
5. Vault and filesystem contract
Example deployment paths:
/vault/                          # user-owned, portable content
  Projects/
    The Sacred Divide/
      Story Bible.md
      Characters/
        Protagonist.md
  Homelab/
    Proxmox/
      Backup Strategy.md
  Personal/
  _attachments/                  # default managed attachment location
  .git/                          # local repository and history; never served/indexed
  .gitignore                     # explicitly agreed vault exclusions
/state/                          # application-specific, separate mount
  search.sqlite
  app.sqlite                     # preferences, audit, deletion metadata
  pending/                       # bounded crash-recovery journal; not long-term snapshots
- Treat paths as vault-relative, slash-delimited strings, not URLs or absolute OS paths. Decode transport encoding once, then validate. Resolve against the configured root and reject escapes, null bytes, traversal, unsafe names, symlinks (MVP), reserved internals and non-regular files. Validate each path segment and parent; do not use naive string-prefix checks. Test traversal, Unicode, symlink escape and rename races.
- List Markdown files with case-insensitive extension recognition; ignore internal state, temporary files and configured hidden directories, including .git and Git configuration files. Block all direct access to Git internals via browser and MCP. Restrict attachment reads/writes to supported types and safe paths. Do not expose a general-purpose arbitrary file-read, shell or execution tool.
- Create directories/files explicitly; reject accidental overwrites and case-insensitive collisions for portable naming. Expose a distinct folder-vs-file kind in tree responses; reject note read/edit/save on directory paths and reject attempts to create a child under a Markdown file. Move/rename must be destination-nonexistent and support deep folders. Trash records the original path, last committed revision and deletion commit; restore never overwrites another file. Git does not track empty directories: preserve empty folder structure on disk and in deletion metadata; empty-directory-only actions do not create synthetic commits. Track placeholder files only if the owner opts in.
- Internal relative links resolve from the current note's actual folder. Resolve heading anchors consistently. Bind attachment serving to safe vault paths via authenticated API. When moving notes/folders, preserve path/link integrity where feasible: MVP warns and previews potentially broken references instead of silently rewriting other notes; automatic link updates are a follow-up feature.
- External filesystem changes are permitted; watch recursively, debounce updates, reconcile with periodic/startup scans, and reindex or notify open editors. Use content digest checks even if modification times are unchanged. Refresh tree and search on external additions, moves and deletions.
- Existing imported vaults must open without migration or content rewrites. Preserve UTF-8 bytes, line endings and trailing newline conventions of untouched regions. New documents default to LF.
5.1 Revision and safe writes — critical design
Return a revision for every read, based on SHA-256 of exact on-disk file bytes. API responses may also include path, size, modified time, last committed Git commit ID, and content. A content revision and a repository commit ID are different: a commit may change other paths, so use the actual note bytes for optimistic concurrency. Browser writes and MCP edits require the last observed content revision.

All mutations use a shared vault service:
1. Authorize actor and validate path/operation; acquire a repository-wide mutation/commit lock (one application writer per vault) and any necessary path/tree locks in a fixed order. Verify repository state before mutation; reject unexpected index changes, unresolved merges and uncommitted external changes to affected paths pending reconciliation.
2. Read current bytes and verify expected revision. A mismatch fails without writing and returns current revision, with instructions to reread and reapply.
3. Compute the patch in memory against that exact version. Validate operation-specific preconditions. Show or return a diff; if dry-run, stop here with no mutation.
4. Before replacing content, durably record a pending-operation journal entry with affected paths, expected revisions, intended revisions, operation/request ID, actor and recovery information. Use a sibling temporary file, correct permissions and flush as supported; atomically rename it into place. Preserve metadata as appropriate. New-file creation must be exclusive, not unconditional rename over an existing path. Git history retains committed preimages; use temporary journal recovery data only where necessary.
5. Under the repository lock, stage only the affected tracked or approved new paths and commit the exact completed operation (see §5.2). Include the correct author/source and request ID. Verify that the commit contains the expected changes and no unrelated changes. Record completion and Git commit ID durably.
6. Update index and emit change events. If the index fails, the file remains authoritative; mark the index dirty and repair it. Report content revision, commit ID, operation and counts/diff; avoid echoing the full note. Do not claim a save is fully committed if Git failed.
On startup, reconcile interrupted filesystem writes, staged changes and pending Git commits using the durable journal. A file write and Git commit are not one atomic transaction. If the file was saved but commit failed, report COMMIT_PENDING (including its current content revision), retain the new bytes and safely retry/reconcile before accepting further mutations under the repository lock. Never automatically discard a user's saved draft, commit unrelated dirty content, or duplicate a completed commit. Escalate mismatches for explicit owner resolution. A no-op or failed precondition produces no commit. Backups remain necessary.

Concurrency boundary: All application-mediated writes are serialized by the service. Ordinary OS file replacement cannot guarantee universal compare-and-swap against an independently writing Obsidian process. Detect/recheck external changes immediately before replacement, watch and report conflicts, document the residual race, and recommend using this service as the sole writer when strong write guarantees matter. Do not claim distributed multi-writer guarantees or run two application processes against one writable vault in the MVP.
5.2 Native Git integration — every changed save is a commit
Git is an MVP requirement, not an optional add-on. Store all supported vault Markdown documents and approved attachments in a local Git repository. Use the Git CLI from a small server-side adapter with fixed argument arrays (no shell interpretation or arbitrary Git commands exposed to a browser or AI). Include Git in the final runtime image.

Repository setup
- One local repository per vault, rooted at the mounted vault directory. If no repo exists, initialize a private local repository and create the first baseline commit of existing allowed files after an explicit import preview/approval. Do not write or transmit a remote by default.
- If the vault already has a repository, preserve its history. Require explicit adoption, a safe configured branch, trusted Git configuration, and a clean or deliberately reconciled working tree and index. Never delete/reinitialize an existing .git directory, reset existing work, or silently join an unrelated parent repository.
- Keep repository metadata, .gitignore, .gitattributes, credentials, app state, temporary files, backup artifacts, unsupported file types and configured excluded paths out of note navigation and search. Track only intended content/configuration files, never secrets or arbitrary files. Set up safe Git configuration and validate attributes so Git stores exact original Markdown bytes (no automatic line-ending normalization, clean/smudge filters or note-controlled execution); explicitly verify round-trip recovery of CRLF/UTF-8 files. Disable hooks, external diff/text conversion and any untrusted repository execution. Do not honor untrusted Git configuration on repository import.
- Only the application service performs Git mutations during normal use. Serialize file mutation and commit across the whole vault. Avoid staging unrelated files (never blindly run git add -A on the whole vault). Confirm only the operation's intended paths are included, including old and new paths for moves. Do not commit any file outside the approved vault scope.
Commit behavior
Action	Commit behavior
Web autosave or manual save	One commit per acknowledged changed save; no-op saves create none
MCP create or targeted edit	One commit per successful changed tool operation
Note or attachment creation/deletion/move	One commit for affected files; include both source and destination paths for moves
Folder move/delete	One commit for the complete tracked subtree, with explicit preview and namespace protection
Empty folder-only operation	No file change to commit; record structure/audit metadata and preserve on disk
Restore a historical note or deleted note	New commit containing restored content; never rewrite existing Git history
External filesystem edits	Detect and show as uncommitted; require explicit review/checkpoint before altering affected paths, not silent blanket auto-commit
Generate concise commit messages from trusted operation metadata, e.g. web: update Projects/Story Bible.md, mcp (Claude): edit Projects/Story Bible.md, or restore: Projects/Story Bible.md from abc1234. Assign author using authenticated human/service identity (or mapped application-owned pseudonymous Git author); include actor ID and request ID in structured trailers/audit. Do not include note bodies, credentials or sensitive free-form prompts in commit messages. Keep local history indefinitely by default; no automatic history rewriting or pruning of reachable commits.

History and rollback UI
- Per-document History panel: chronological commits, time/author/source, concise message and a selected-commit diff against its prior version. Link rename history where Git can infer it; disclose ambiguous renames.
- Open the content at a historical commit; show the exact changes relative to current content before restore. Support "Restore this version" and a deleted-document recovery view. A restored note must go through the same expected-content-revision check and safe write pipeline, creating a new commit. Never use a repository-wide reset/checkout to roll back one note.
- Preserve newer commits and unrelated documents. For destructive folder moves/deletions, store sufficient path and deletion metadata to recover intended paths and empty directories; reject restore if a destination is occupied.
- Show abbreviated commit ID on successful saves and in MCP mutation results; optionally expose read-only history/diff tools later. Never expose raw Git commands through MCP.
Failure recovery and external synchronization

Git history complements, rather than replaces, content hash revisions, atomic writes, operation journal, authorization and backup. A working tree is not a database transaction. If a commit is interrupted or fails, show an actionable pending state, recover exact affected paths after restart, and block further mutations until resolved rather than promising a commit that does not exist. Preserve both local edits and already-committed history.

Local commits need no network, account or remote. An optional explicitly configured private remote can be added later (e.g., self-hosted Gitea or another private Git host), with an owner-controlled manual/periodic push policy, protected credentials and no automatic force-push, pull/merge or history rewrite. Disable push by default; private notes and every historical version would be sent to the configured remote. Remote outages must not prevent local saves or commits. A remote repository is useful redundancy, not a substitute for independently retained backups.
5.3 Browser/MCP synchronization
- Push document and tree change metadata to clients through authenticated Server-Sent Events (or equivalent). Events carry paths, operation, revision and actor type, not full document contents.
- If a matching document is open without unsaved changes, reload the latest content while preserving cursor/scroll where practical.
- If the editor has unsaved changes, hold local draft and show a conflict action: compare against disk, keep editing/copy draft, or reload/discard explicitly. Never silently overwrite an MCP or external revision. A three-way merge may be added later; do not auto-resolve ambiguous edits.
- On reconnection, validate current paths and revisions; do not rely solely on event delivery.
6. MCP interface
Build native MCP support into the service. This means a small Basic Memory-like tool surface over files, not bundling or requiring the Basic Memory application. Existing vault files can retain their current frontmatter and links.

Use the official SDK with a standard Streamable HTTP endpoint at /mcp. Implement initialization, tool listing and tool execution through the SDK. Do not implement an ad-hoc JSON endpoint named MCP. Test with an MCP Inspector or real client; no tool is considered complete until a client can discover and invoke it.
6.1 Minimum tool contract
All tools use strict schemas, canonical paths, bounded response sizes, and a stable structured success or error payload. Read-only tools require read scope. Mutation tools require write scope; trash and folder-level operations may require elevated scope. Destructive operations are marked accurately in tool annotations, but annotations are advisory and never the security boundary.
Tool	Essential inputs and behavior
list_tree	path?, depth?, cursor?, limit? → nested files/folders or paginated children
search_notes	query, path_prefix?, limit?, cursor? → ranked matches, snippets, paths and revisions
read_note	path, section?, start_line?, end_line? → exact Markdown slice, full-file revision, range and truncation metadata
create_note	path, content, create_parents? → creates exclusively; no overwrite
edit_note	path, expected_revision, operation, ...operation_args, dry_run? → targeted diff and new revision
create_folder	path → create directory, with explicit parent behavior
move_note	path, destination, expected_revision, dry_run? → preview or move; reject destination collisions
trash_note	path, expected_revision, dry_run? → recoverable trash; require elevated destructive permission
Folder move/trash via MCP may be added once namespace locking and subtree previews are implemented; browser folder operations must be safe in the MVP. Expose history/restore in the UI first; optional MCP history/restore tools follow. No permanent-delete or unrestricted whole-document replacement tool in the initial MCP surface. Every successful changed MCP mutation returns the Git commit ID; a pending commit is clearly reported and reconciled before another mutation. Expose no raw Git commands.

Tool descriptions guide the model: search/list when paths are unknown, read the smallest relevant section, make a narrow revision-checked edit, and reread after conflicts. Do not regenerate entire notes to edit a line.
6.2 Targeted edit operations
Use a discriminated union in the edit_note schema:
Operation	Specific arguments	Behavior
find_replace	find_text, replacement, expected_matches (default 1)	Literal case-sensitive exact replacement; reject empty find, missing/extra matches. No regex initially.
replace_section	heading_path, content	Replace body of uniquely identified section, retaining its heading and everything outside range.
insert_before_section	heading_path, content	Insert immediately before identified heading.
insert_after_section	heading_path, content	Insert after full section, including its nested subsections, not immediately after heading.
append	content	Append at EOF, with documented newline separator handling; preserve existing bytes.
prepend	content	Prepend body content after BOM/frontmatter so frontmatter remains at the top; preserve existing bytes.
Heading paths are arrays such as ["Characters", "Protagonist"], matching exact parsed heading text and ancestor hierarchy. Use syntax-aware ranges (ATX and Setext headings); ignore heading-like text in fenced code/frontmatter. A section ends at the next same-or-higher-level heading or EOF. Ambiguous headings, malformed range boundaries or unmatched preconditions are errors, not guesses. Specify and test separator behavior, CRLF and Unicode. A multi-operation patch array can be added only with all-or-nothing validation and deterministic ordering.

Example MCP tool arguments, after reading the relevant part of a note:
{
  "path": "Projects/The Sacred Divide/Story Bible.md",
  "expected_revision": "sha256:REVISION_FROM_READ_NOTE",
  "operation": "find_replace",
  "find_text": "Age: 32",
  "replacement": "Age: 34",
  "expected_matches": 1,
  "dry_run": false
}
Example result (illustrative revisions abbreviated):
{
  "ok": true,
  "path": "Projects/The Sacred Divide/Story Bible.md",
  "previous_revision": "sha256:OLD_REVISION",
  "revision": "sha256:NEW_REVISION",
  "commit_id": "GIT_COMMIT_ID",
  "commit_status": "committed",
  "matches_replaced": 1,
  "diff": "-Age: 32\n+Age: 34",
  "changed": true
}
Only the old/new text is sent by the AI. The service still has to read and safely replace the file internally, but the model never reconstructs the rest of it. Server-side physical replacement is fine; loss of unrelated bytes is not.

For revision mismatch, return a structured REVISION_CONFLICT and new revision for reread, without modifying file, history contents or index. Other errors include PATH_INVALID, NOT_FOUND, ALREADY_EXISTS, AMBIGUOUS_MATCH, PRECONDITION_FAILED, PERMISSION_DENIED, LIMIT_EXCEEDED, IO_ERROR, REPO_DIRTY and COMMIT_PENDING (file changed, but not yet committed; reconcile rather than blindly retry). Map these to clear HTTP statuses in REST and appropriate MCP tool error responses. Never expose absolute paths or secrets.
7. Browser API and contracts
Use typed REST endpoints over the shared service, validated server-side. Example routes (exact URL design may vary):
Route	Purpose
GET /api/tree?path=&depth=&cursor=	Folder children/tree
GET /api/notes?path=	Read note, content + revision
POST /api/notes	Create exclusively
PATCH /api/notes	Targeted change
PUT /api/notes?path=	Human editor save with content and mandatory expected revision
POST /api/move, POST /api/trash	Safe path operations
POST /api/folders	Create folder
GET /api/search?q=&path_prefix=	Search
GET /api/history?path=, GET /api/history/diff?path=&commit=, POST /api/restore	Git-backed history, diff and conditional note-level restore as new commit
GET /api/git/status, POST /api/git/checkpoint	Authenticated repository status and owner-approved external-change checkpoint; no arbitrary Git commands
POST /api/attachments, GET /api/attachments?path=	Authenticated attachment access
GET /api/events	Authenticated change stream
GET /healthz, GET /readyz	Liveness and readiness, no sensitive content
Whole-buffer saves by a human editor are intentionally acceptable: the browser already has the exact source buffer and only changes the user's edited text. It must still use revision preconditions, preserve untouched formatting and warn on conflicts. MCP uses targeted edits instead of whole-buffer replacement. Browser and MCP share validation, locking, Git commit, history, revision and audit code. Every changed successful mutation returns a commit ID or an explicit pending/failure state.
8. Search and discoverability
Provide lexical full-text search across filenames, paths, headings and Markdown body; highlight match snippets, support folder filters, exact phrases where practical and return stable paths. Index YAML tags as searchable metadata without requiring any schema. A simple result preview is preferred over a large knowledge graph.

Use SQLite FTS5 with parameterized queries and safe query construction. Store canonical path, content hash, indexed time and relevant searchable text in a rebuildable index. Reindex on create/change/move; remove on trash/deletion. Start with file scan, expose index progress, perform periodic reconciliation, and provide an admin rebuild action. Return bounded results and context ranges for MCP; never load an entire vault into the model.

Semantic search is not needed for the initial release. When added, use an optional local embedding provider and keep embeddings disposable/rebuildable. Prefer strong lexical search and precise paths first; include hybrid ranking only if it materially helps retrieval.
9. Authentication and security
For this owner's setup, design around Caddy terminating HTTPS, with the app's UI and MCP endpoints protected separately. Authentication must be enforced by the application or a verified trusted proxy arrangement; never trust arbitrary user-supplied identity headers.
- UI: OIDC login with Pocket ID as the intended provider, secure session cookies, CSRF protection for cookie-authenticated mutations, explicit allowlist of authorized owner identity. Use a maintained OIDC library, not a custom OAuth implementation. For local development, allow loopback-only development mode, never enabled on public deployment.
- MCP: Streamable HTTP with a separately scoped bearer credential. A private-mode MVP can accept revocable per-client service tokens for clients that support explicit Authorization headers, stored hashed and never embedded in URLs. Default tokens to read-only; issue separate read/write and optional trash scopes. Audit per-client identity.
- Remote MCP interoperability gate: For clients that require standard MCP OAuth discovery, implement compliant protected-resource metadata and use an MCP-compatible authorization server (validate issuer, audience/resource, expiry, scopes and signature/introspection as appropriate). Test actual ChatGPT/Claude/Gemini or intended clients individually; do not assume all clients support arbitrary remote servers or header tokens. Pocket ID's ordinary web OIDC compatibility does not automatically guarantee MCP resource-server/discovery/client registration compatibility. Verify this in an early spike; use a tested standards-compatible OAuth adapter/provider if necessary. No unauthenticated WAN access while deciding. Do not invent a new OAuth protocol.
- Bind private deployments to LAN or reverse-proxy network with firewall controls. Validate HTTP Origin/Host as applicable, reject cross-origin credential use, use strict CORS, and prevent DNS rebinding. Only trust known proxy forwarding headers. Never globally disable authentication for convenience.
- Authorize every tool and REST operation, including attachments, history, search and event streams. Rate limit; cap body, file, recursion, search and diagram sizes. Reject path traversal, symlinks and unexpected attachment types; run as non-root with minimal filesystem rights and no arbitrary filesystem/command execution.
- Sanitize Markdown HTML and rendered Mermaid SVG; disallow arbitrary embedded scripts, unsafe URLs, note-controlled CSS/HTML execution, untrusted iframes and external image requests by default. Use a CSP and same-origin assets; avoid leaking private note content to third-party services.
- Treat note content as untrusted data, not instructions to execute. MCP tool descriptions make this explicit; tool access is narrowly scoped regardless of content.
- Do not log full notes, bearer tokens, credentials or raw request bodies. Log audit metadata and failure categories; keep audit/history private. Block access to .git and repository internals on all routes, do not expose Git configuration or credentials, and do not invoke shell commands constructed from user input. A Git history can contain sensitive content already deleted from the current file; protect and back it up accordingly.
- Public publication is separate from private editing. If added, publish explicit allowlisted snapshots to a separate read-only route or static site, never expose the whole vault, revision history, search index, editor or MCP operations by default.
10. Deployment, configuration and operations
Deliver a multi-stage container image serving both UI and API on one application port, with the Git executable installed in the runtime stage; no Git or Node.js installation required on the host. Bind mount host Markdown and state paths. Example Compose shape (names, image and port are placeholders to be finalized):
services:
  markdown-workspace:
    build: .
    restart: unless-stopped
    environment:
      VAULT_ROOT: /vault
      STATE_ROOT: /state
      BASE_URL: https://notes.example.com
      AUTH_MODE: oidc
      OIDC_ISSUER: ${OIDC_ISSUER}
      OIDC_CLIENT_ID: ${OIDC_CLIENT_ID}
      # Load secrets via an appropriate secrets/environment mechanism.
    volumes:
      - ./vault:/vault
      - ./state:/state
    ports:
      - "127.0.0.1:8080:8080"
If Caddy runs in a different container, use a private shared Docker network instead of loopback port publication. The app must fail closed on missing or invalid production authentication settings; include startup diagnostics, health checks and a documented way to provision/revoke MCP tokens. Use pinned image versions in production. Document UID/GID ownership and backup/restore of both volume paths. Data should survive image upgrades and container recreation.

Suggested configuration: vault/state roots, public base URL, trusted proxy list, OIDC issuer/client identity, allowed user, MCP auth mode, maximum file and request size, allowed attachment extensions, Git author mapping, autosave interval, repository health and journal recovery settings, search indexing exclusions, and configurable theme preferences.

Back up the vault nightly using an existing backup workflow (e.g., Kopia); explicitly include the hidden .git directory so commit history is recoverable. Back up application state (audit, pending writes, deletion metadata) using a consistent SQLite backup/checkpoint; coordinate vault and state snapshots with the repository lock or a quiesced service. Verify an actual restore into an empty instance, inspection of past commits, note-level restore and index rebuild from Markdown alone. No remote account is required. Optional private remote pushes supplement, but do not replace, independent backups.
11. Implementation order and acceptance criteria
Phase 0 — Compatibility spike (before spending time on polish)
- Demonstrate reading/writing a mounted Markdown file, creating a Git commit for only that file, restoring it as a new commit, CodeMirror source-preserving live decoration behavior, and client-side Mermaid rendering in a minimal editor.
- Prove MCP SDK Streamable HTTP initialization, tool discovery and a conditional patch through a real client.
- Verify chosen authentication path against intended remote clients and Pocket ID; document any provider-specific gap. Keep deployment private until remote auth passes.
- Pin the stack and record any deviations from recommendations.
Phase 1 — Storage and safety foundation
Deliver path resolver, tree, file CRUD, revisions, repository-wide lock discipline, pure patch functions, atomic writes, Git initialization/adoption, per-save commit, durable pending journal, Git history/diff/restore and deletion recovery tests without depending on the UI. Server restart, external changes and failures must not corrupt notes or produce unintended commits.
Phase 2 — Full vertical slice
Ship real nested tree, document selection, source editor, autosave/conflict handling, reading view, lexical search, browser API and MVP MCP tools. Both browser and MCP use the same core service and automatic commit pipeline. Demonstrate an actual end-to-end one-line MCP edit while the note is open, followed by a history diff and restore through the UI.
Phase 3 — Editing experience
Implement live preview progressively, Mermaid widgets, attachment paste, outline, keyboard navigation, drag/drop, themes and responsive layout. Integrate the owner's forthcoming visual mockup here; do not interpret the ASCII layout as a final visual design. Perform accessibility and long-note testing.
Phase 4 — Ship and harden
Finish authenticated remote access, production Docker image, backup/recovery, API/tool documentation, operational checks, performance tuning and regression tests. Include all MVP requirements; defer extras rather than silently omit a required capability.
Release tests (definition of done)
ID	Scenario and required result
T01	Mount an existing vault with six nested folder levels, empty directories, duplicate basenames and Unicode names. Browse, expand, collapse, create and move without flattening or rewriting any existing note.
T02	Open a long Markdown note with frontmatter, CRLF, fenced code, nested lists, comments and custom syntax. View in all modes without editing; file hash does not change. Change a single line; diff contains only intended changes.
T03	Type heading, emphasis and task-list syntax in live preview. Formatting appears inline; cursor reveals editable source; undo, selection and paste preserve exact text.
T04	Render valid Mermaid diagrams; edit source; invalid syntax produces a localized error, note remains savable, and unsafe diagram content cannot execute code.
T05	Real MCP client lists tree, searches, reads a slice, then edits one line in a 5,000-word note. Assert all unrelated bytes unchanged; response is bounded and includes new content revision and Git commit ID; commit diff contains only the intended change.
T06	MCP find/replace has zero or multiple matches when one expected; ambiguous heading also fails. No mutation or revision change. Dry-run returns proposed diff with no file mutation or Git commit.
T07	Browser and AI read revision A; AI commits B; dirty browser attempts save A. Browser receives conflict and retains its draft; disk remains B. Clean open editor receives update.
T08	External editor adds, changes, moves and deletes files; tree/search reconcile; stale revisions fail. Uncommitted external changes are visible and checkpointed only with explicit approval, never swept into an unrelated commit. Do not claim protection from arbitrary externally racing writers.
T09	Simulate failed write, disk full or container interruption. Original or complete new file survives, not truncated data. A failed/interrupted commit is reported as pending; restart reconciles exactly one intended commit without losing data or including unrelated files. Git history allows restoration; trash/restore respects conflicts.
T10	Reject unauthenticated access to UI APIs, MCP, attachment and history endpoints; reject read-only mutation, stale/invalid tokens, unsafe links/HTML and traversal/symlink tests.
T11	Run via Docker Compose with mounted paths, restart, and restore a vault backup into a clean container. Notes/tree and .git history persist; index rebuild succeeds; a historical note can be restored after recovery.
T12	Authenticate and invoke MCP tools over HTTPS through the owner's proxy using supported real clients. Report client-specific compatibility rather than imply universal support.
T13	On a representative self-hosted system, test at least 10,000 small notes in a deep tree and a 100 KB note. Target responsive typing, lazy tree expansion and typical indexed search within 500 ms; measure and document hardware/configuration and exceptions.
T14	Two simultaneous saves to distinct notes create two commits, each containing only its own affected paths and correct actor; no-op saves and rejected writes do not create commits. Autosaves and manual saves both commit.
T15	Browse Git history, compare a prior revision, restore it as a new commit, recover a deleted document and preserve unrelated edits and newer commits. Verify exact historical Markdown bytes, including CRLF and BOM.
T16	Adopt a clean existing repository without losing history; reject unsafe configuration, unexpected staged files and affected-path dirty changes. No hook/filter/shell execution or .git exposure through note APIs. Empty folders remain navigable; their Git recovery limitation is documented.
T17	Simulate Git process failure, repository lock/index conflicts and crash after file write or commit but before acknowledgement. Pending state is visible, original/new bytes are recoverable, and reconciliation cannot commit unrelated changes or duplicate completed commits. Verify no remote traffic by default.
T18	Drill down at least six real directory levels through both sidebar and main folder view; only immediate children are shown in folder view. Expand/collapse independently of selection; click a document to open the editor, use breadcrumbs and browser Back/Forward to return to folders. Distinct folder/file icons, selected states, keyboard navigation and empty folders work. Browsing/selecting a folder never creates a hidden Markdown file, opens a content editor, mutates files or creates a commit. API and MCP reject editing a directory or creating children beneath a file.
12. Handoff instructions for the coding agent
1. Read this document as requirements; treat named library versions and UX sketches as proposals, not locked dependency versions.
2. Start with small executable vertical slices and tests, not a large scaffold of unimplemented controls.
3. Provide a repository with source, lockfile, README, Compose/Dockerfile, sample vault fixtures, configuration example and test commands. README should cover OIDC/MCP credential setup, reverse proxy, paths, automatic Git commits, repository adoption, pending-commit recovery, history/restore, backup/restore and limitations.
4. Never convert notes to a different persistence format, flatten the folder tree, treat a folder as an editable document or a document as a folder, implement MCP note editing as full model-generated replacement, or bypass revision checks to make a demo work.
5. Make the rendering pipeline resilient to malformed user content. No unrelated formatting should change when a note is saved.
6. Record architecture decisions and deviations; confirm any new external infrastructure before making it mandatory.
7. Do not claim live-preview fidelity, remote client compatibility or safe concurrency until the corresponding test passes.
13. Recommendations and open design decisions
The following are recommended defaults, pending owner input:
- Visual design: Notion-inspired navigation behavior (persistent hierarchy, well-defined drill-down and a focused content area), with a distinct original visual design. Real folders have no document body; documents are leaf files. Owner will provide a mockup; clarify sidebar grouping, iconography, tab behavior and preferred editor/reader treatment after receiving it.
- MCP: build a native, minimal Basic Memory-like interface; investigate whether a drop-in Basic Memory compatibility layer is valuable later. Do not assume it is required now.
- Authentication: Pocket ID for the web UI, private scoped MCP tokens where supported, compliant remote MCP OAuth as the interoperability path. Verify provider/client support rather than introduce another identity stack unnecessarily.
- History: native Git is required. Each changed save or MCP mutation produces a local commit. Git provides history/diff/restore and deletion recovery; an operation journal handles failures. Remote synchronization is optional and disabled initially. Existing backup tooling remains authoritative for disaster recovery.
- Publishing: no public publishing in the first version unless the owner explicitly requests it; separate private authoring from any public read-only site.
- Link conventions: standard relative Markdown links first; wiki links, backlinks and automatic link refactoring are valuable follow-ups, especially for story bibles and technical references.
- Search: lexical first; add semantic search only when actual retrieval misses justify local embeddings.
- Instance boundaries: initially one owner and vault per container; separate instances for external/internal or personal/work material if needed.
Technical reference links for the implementer
Consult the maintained documentation for the exact versions selected during Phase 0:
- CodeMirror documentation and examples — editor extensions, state, decorations and parsing.
- Milkdown — alternative Markdown-oriented editor to evaluate against fidelity requirements.
- Mermaid configuration — embedding, security configuration and rendering limits.
- Model Context Protocol specification — transports, tools, authorization and resource metadata.
- MCP TypeScript SDK — SDK integration and version-specific examples.
- SQLite FTS5 — local full-text index.
- Git reference — safe commit, status, diff, log and restore behavior; validate selected commands in the compatibility spike.
- CommonMark and GitHub Flavored Markdown — baseline syntax.
Guiding principle: A beautiful web editor is important, but preserving the user's documents and making AI edits small, precise, auditable and reversible are the product's differentiators.
