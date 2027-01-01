import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { VaultError } from "../errors.ts";
import { waitForLock } from "../lock.ts";
import { Git, blobId, type GitFile } from "../git/git.ts";
import { LinkIndex, type Plan } from "../links/index.ts";
import { checkCommit, compare, history, movedTo, readVersion, versionsAt, type Version } from "./history.ts";
import { MANY, OutsideScanner, SETTLE_MS, changeKey, keyPaths, visible, type HeldChange, type OutsideChange } from "./outside.ts";
import { ATTACHMENTS, checkFile, isAttachment, numbered } from "./files.ts";
import { isHidden, isNote, locate, type Kind } from "./paths.ts";
import { movedPath } from "../links/names.ts";
import { recent, recorded, type RecentRequest } from "./recent.ts";
import { Trash, type TrashItem } from "./trash.ts";
import { flush, sameTree, snapshot, treeRevision, type Snapshot } from "./tree.ts";

export interface Actor {
  kind: "web" | "mcp" | "system" | "outside";
  name: string;
  /** Permanent user id, so history still identifies people after a username changes. */
  userId?: string;
}
export interface SaveRequest {
  path: string;
  /** Revision last read by the caller, or null to create a new note. */
  expected: string | null;
  bytes: Uint8Array;
  actor: Actor;
  requestId?: string;
  /** Why, in a few words. Kept in the commit. */
  reason?: string | undefined;
}
export interface SaveResult { changed: boolean; revision: string; commit: string }

interface Request { actor: Actor; requestId?: string; /** Why, in a few words. Kept in the commit. */ reason?: string | undefined }
/** For a note, `expected` is its revision. For a folder, it is the revision from inspect(). */
interface ItemRequest extends Request { path: string; kind: Kind; expected: string }
/** The commit is null when Git tracks nothing in the item. */
export interface ItemResult { path: string; commit: string | null }
export interface MoveResult extends ItemResult {
  /** Present when links were asked for. */
  links?: { /** Notes whose links now lead to the new place. */ updated: string[]; /** Notes with links that could not be updated. */ left: string[]; /** True when an error stopped it. It is finished before the next change. */ pending: boolean };
}
/** What undoing did. The path is null when the item went to the trash. */
export interface UndoResult { path: string | null; commit: string | null }

/** Named points where a crash is simulated in tests. */
export const STEPS = ["objects", "journal", "temp", "swap", "ref", "index"] as const;
/** The same for moves, trash and restore. Only notes pass "link", and only restore passes "temp". */
export const ITEM_STEPS = ["objects", "journal", "temp", "link", "swap", "ref", "index", "kept"] as const;
/** The same for the link updates that follow a move. "links file" comes before each note is replaced. */
export const LINK_STEPS = ["links journal", "links start", "links file", "links swap", "links ref", "links index"] as const;
export type Step = (typeof STEPS)[number] | (typeof ITEM_STEPS)[number] | (typeof LINK_STEPS)[number];

/** Notes larger than this are listed, moved and kept in history, but not opened, edited or searched inside. */
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;

/** How long a change waits for a backup of the same vault. */
const MAX_WAIT_MS = 60_000;

/** Something changed in the vault. Never carries note content. */
export interface VaultEvent {
  /** "outside" means another program's changes appeared, changed or went away, before being recorded. */
  operation: "save" | "move" | "trash" | "restore" | "record" | "folder" | "outside" | "links" | "emptied";
  /** Where the item was. Null when it is new, and when `paths` is used. */
  from: string | null;
  /** Where the item is now. Null when it was deleted, and when `paths` is used. */
  to: string | null;
  /** The files affected by "record", "outside" and "links". */
  paths: string[];
  /** The new revision of a saved note. */
  revision: string | null;
  /** Null when the actor is not known, such as after finishing an interrupted change. */
  actor: { kind: Actor["kind"]; name: string } | null;
}

interface SaveEntry {
  id: string; path: string; branch: string; parent: string; commit: string; blob: string;
  oldRevision: string | null; newRevision: string; temp: string; actor?: VaultEvent["actor"];
}
/** A move, trash or restore: one rename on disk plus at most one commit. A record only commits what is already on disk. */
interface ItemEntry {
  id: string; action: "move" | "trash" | "restore" | "record"; kind: Kind; branch: string; parent: string; commit: string | null;
  /** Vault paths. Trash moves the item to a hidden name first, and restore builds it at one. */
  from: string; to: string;
  /** Identifies the item after its rename. Null for restore, which has not built it yet. */
  inode: string | null;
  /** The trash item being filled or emptied. */
  trash: string | null;
  /** Tracked paths whose Git index lines change. */
  paths: string[];
  actor?: VaultEvent["actor"];
}
/** New text for notes that link to something being moved. Written before the move, and carried out after it. */
interface LinksEntry {
  id: string; action: "links"; branch: string; from: string; to: string;
  /** The notes, at their paths after the move. */
  files: { path: string; old: string; next: string; oldRevision: string; newRevision: string }[];
  actor: Actor; requestId: string;
}
type JournalEntry = SaveEntry | ItemEntry;
type Change = { path: string; mode: string; blob: string } | { path: string; blob: null };
interface Description { operation: string; summary: string; trailers?: Record<string, string>; reason?: string | undefined }

export const revisionOf = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const readOrNull = (file: string) =>
  readFile(file).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });

/** What a saved file is. Only notes and attachments are ever saved. */
const kindOf = (path: string): Kind => (isNote(path) ? "note" : "file");
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const sibling = (path: string, name: string) => (parentOf(path) ? `${parentOf(path)}/${name}` : name);
const tooLarge = () => new VaultError("LIMIT_EXCEEDED", `Notes over ${MAX_NOTE_BYTES / 1024 / 1024} MB cannot be opened or edited here.`);
const who = ({ kind, name }: Actor) => ({ kind, name });
const alreadyThere = () => new VaultError("ALREADY_EXISTS", "Something with that name already exists there.");

async function writeDurably(file: string, data: Uint8Array | string, mode = 0o644) {
  const handle = await open(file, "wx", mode);
  try {
    await handle.writeFile(data);
    await handle.chmod(mode);
    await handle.sync();
  } finally { await handle.close(); }
}

/** One instance per vault. Changes run one at a time, and each makes at most one commit. */
export class Vault {
  readonly root: string;
  readonly git: Git;
  /** Whether outside edits are looked for and recorded. When they are not, they all wait for a person, and are still never overwritten. */
  recordsOutside = true;
  #pending: string;
  #work: string;
  /** Held during every change, so a backup by another process never copies half of one. */
  #lock: string;
  #trash: Trash;
  /** Which note links to what. */
  readonly links: LinkIndex;
  #scanner: OutsideScanner;
  /** When each outside change was first seen in its present state. */
  #firstSeen = new Map<string, number>();
  #tail: Promise<unknown> = Promise.resolve();
  #onStep: (step: Step) => void | Promise<void>;
  #listeners = new Set<(event: VaultEvent) => void>();

  private constructor(root: string, state: string, onStep: (step: Step) => void | Promise<void>) {
    this.root = root;
    this.git = new Git(root);
    this.#pending = join(state, "pending");
    this.#work = join(state, "work");
    this.#lock = join(state, "vault.lock");
    this.#trash = new Trash(state);
    this.links = new LinkIndex(root);
    this.#scanner = new OutsideScanner(this.git);
    this.#onStep = onStep;
  }

  static async open(root: string, state: string, onStep: (step: Step) => void | Promise<void> = () => {}) {
    const vault = new Vault(root, state, onStep);
    await vault.git.assertSafe();
    await mkdir(vault.#pending, { recursive: true });
    const unlock = await waitForLock(vault.#lock);
    try {
      await rm(vault.#work, { recursive: true, force: true }); // private Git indexes only
      await mkdir(vault.#work, { recursive: true });
      await mkdir(join(state, "trash"), { recursive: true, mode: 0o700 });
      await vault.#recover();
      await vault.#trash.prepare();
    } finally { unlock(); }
    return vault;
  }

  /** Calls back after every change, until the returned function is called. */
  subscribe(listener: (event: VaultEvent) => void) {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  #emit(event: Partial<VaultEvent> & Pick<VaultEvent, "operation">) {
    this.links.changed();
    for (const listener of this.#listeners) {
      try { listener({ from: null, to: null, paths: [], revision: null, actor: null, ...event }); } catch { /* must never interrupt a save */ }
    }
  }

  /** Resolves once the changes requested so far are done. */
  async idle() { await this.#tail; }

  async read(path: string) {
    const { file, exists } = await locate(this.root, path, "note");
    if (exists && (await stat(file)).size > MAX_NOTE_BYTES) throw tooLarge();
    const bytes = exists ? await readOrNull(file) : null;
    if (!bytes) throw new VaultError("NOT_FOUND", "There is no note at that path.");
    return { bytes, revision: revisionOf(bytes) };
  }

  /** The folders, notes and attachments directly inside a folder. An empty path means the whole vault. */
  async list(path: string): Promise<{ folders: string[]; notes: string[]; files: string[] }> {
    const at = path === "" ? { file: this.root, exists: true } : await locate(this.root, path, "folder");
    if (!at.exists) throw new VaultError("NOT_FOUND", "There is no folder at that path.");
    const items = (await readdir(at.file, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      throw e.code === "ENOENT" ? new VaultError("NOT_FOUND", "There is no folder at that path.") : e; // moved a moment ago
    })).filter((e) => !isHidden(e.name));
    const { compare: order } = new Intl.Collator("en", { numeric: true });
    const names = (keep: typeof items) => keep.map((e) => e.name).sort((a, b) => order(a, b) || (a < b ? -1 : 1));
    return { folders: names(items.filter((e) => e.isDirectory())), notes: names(items.filter((e) => e.isFile() && isNote(e.name))),
      files: names(items.filter((e) => e.isFile() && isAttachment(e.name))) };
  }

  /** What moving or trashing a folder would affect. Its revision must be sent back with the request. */
  async inspect(path: string) {
    const { tree, tracked, revision } = await this.#examine(path, "folder", null);
    const files = tree.files.map((f) => f.path);
    return { revision, folders: tree.folders.length - 1, notes: files.filter(isNote).length, others: files.filter((f) => !isNote(f)),
      /** Files with no history. The trash keeps its own copy of these. */
      untracked: files.filter((f) => !Object.hasOwn(tracked, f)) };
  }

  /** Notes whose links would lead nowhere or elsewhere if an item moved, or was deleted when `to` is null. `left` lists those that a move could not update. */
  async linkChanges(path: string, to: string | null): Promise<{ notes: string[]; left: string[] }> {
    if (to === null) { const notes = await this.links.affected(path, null); return { notes, left: notes }; }
    const { rewrites, left } = await this.#planLinks(path, to, "HEAD");
    return { notes: [...new Set([...rewrites.map((r) => r.path), ...left])].sort(), left };
  }

  /** Works out new links for a move. Notes that Git does not hold as they are on disk are left alone, because a change could not be undone. */
  async #planLinks(path: string, to: string, commit: string): Promise<Plan> {
    const plan = await this.links.plan(path, to);
    const known = new Map(plan.rewrites.length ? (await this.git.files(commit)).map((f) => [f.path, f]) : []);
    const safe = plan.rewrites.filter((r) => known.get(r.path)?.blob === blobId(r.bytes) && known.get(r.path)!.mode !== "120000");
    return { rewrites: safe, left: [...new Set([...plan.left, ...plan.rewrites.filter((r) => !safe.includes(r)).map((r) => r.path)])].sort() };
  }

  /** The vault's latest changes, newest first. */
  recent(request: RecentRequest) { return recent(this.git, request); }

  history(path: string, limit = 100) { return history(this.git, path, limit); }
  version(version: Version) { return readVersion(this.git, version); }
  /** The note at a path as it was right after each commit, whatever it was called then. */
  versionsAt(path: string, commits: string[]) { return versionsAt(this.git, path, commits); }
  /** Where a note that is no longer at this path was moved to, if Branchmark moved it. */
  movedTo(path: string) { return movedTo(this.git, path); }
  compare(older: Version | { current: string } | null, newer: Version | { current: string } | null) { return compare(this.git, older, newer); }

  async listTrash() {
    return (await this.#trash.list()).map(({ tree, tracked, ...item }) => {
      const only = tree.files.filter((f) => !Object.hasOwn(tracked, f.path)).map((f) => (f.path ? `${item.path}/${f.path}` : item.path));
      return { ...item, files: tree.files.length, /** How many files exist nowhere but in the trash, and the first of them. */ lost: only.length, only: only.slice(0, 100) };
    });
  }

  /** Removes exactly these items from the trash, for good. What Git holds of them stays in the history. */
  emptyTrash({ ids, actor }: { ids: string[]; actor: Actor }): Promise<{ removed: number }> {
    return this.#exclusive(async () => {
      let removed = 0;
      for (const id of new Set(ids)) {
        const item = await this.#trash.read(id).catch((e) => { if (e instanceof VaultError && e.code === "NOT_FOUND") return null; throw e; }); // restored meanwhile
        if (!item) continue;
        await this.#trash.discard(id);
        removed++;
      }
      if (removed) this.#emit({ operation: "emptied", actor: who(actor) });
      return { removed };
    });
  }

  /** Changes made by other programs: those about to be recorded, and those that need a person. */
  listOutside() {
    return this.#exclusive(async () => {
      const { ready, waiting, held } = await this.#sortOutside((await this.#head()).parent, Date.now());
      return { waiting: [...ready, ...waiting], held };
    });
  }

  /** Records settled outside changes as one commit. Deletions and large batches wait for acceptOutside(). */
  async recordOutside(now = Date.now()): Promise<{ commit: string | null; recorded: OutsideChange[]; held: HeldChange[] }> {
    if (!this.recordsOutside) return { commit: null, recorded: [], held: [] };
    return this.#exclusive(async () => {
      const head = await this.#head();
      const { ready, held } = await this.#sortOutside(head.parent, now);
      if (!ready.length || await this.#scanner.busy()) return { commit: null, recorded: [], held };
      return { commit: await this.#record(head, ready, { kind: "outside", name: "Another program" }, randomUUID()), recorded: ready, held };
    });
  }

  /** Records outside changes a person has reviewed, exactly as they were listed. */
  acceptOutside({ changes, actor, requestId = randomUUID() }: Request & { changes: OutsideChange[] }): Promise<{ commit: string }> {
    return this.#exclusive(async () => {
      if (await this.#scanner.busy()) throw new VaultError("PRECONDITION_FAILED", "Another Git tool is partway through a change. Finish that first.");
      const head = await this.#head();
      const current = new Map((await this.#scanner.scan(head.parent)).changes.map((c) => [changeKey(c), c]));
      const chosen = [...new Set(changes.map(changeKey))].map((key) => current.get(key));
      if (!chosen.length || !chosen.every((c) => c !== undefined))
        throw new VaultError("REVISION_CONFLICT", "These changes are no longer the same. Look at them again first.");
      return { commit: await this.#record(head, chosen, { ...actor, kind: "outside" }, requestId) };
    });
  }

  /** Puts back a file another program deleted, as it was in the last commit. Never replaces anything. */
  undoOutsideDeletion(path: string): Promise<void> {
    return this.#exclusive(async () => {
      const { parent } = await this.#head();
      const lost = (await this.#scanner.scan(parent)).changes.some((c) => c.change === "deleted" && c.path === path);
      const tracked = lost ? (await this.git.files(parent, path)).find((f) => f.path === path) : undefined;
      if (!tracked || tracked.mode === "120000") throw new VaultError("NOT_FOUND", "There is no deleted file at that path.");
      const folder = parentOf(path);
      if (folder && visible(folder)) await locate(this.root, folder, "folder"); // refuses links on the way
      const file = join(this.root, path);
      const temp = join(this.root, sibling(path, `.branchmark-${randomUUID()}.tmp`));
      await mkdir(dirname(file), { recursive: true });
      try {
        await writeDurably(temp, (await this.git.raw(["cat-file", "blob", tracked.blob])).stdout, tracked.mode === "100755" ? 0o755 : 0o644);
        await link(temp, file).catch((e: NodeJS.ErrnoException) => { throw e.code === "EEXIST" ? alreadyThere() : e; });
      } finally {
        await rm(temp, { force: true });
      }
      await flush(dirname(file));
      this.#emit({ operation: "outside", paths: [path] });
    });
  }

  /** Packs Git's many small files into one once there are over `most`. Removes nothing: every version stays. */
  pack(most = 2_000): Promise<boolean> {
    return this.#exclusive(async () => {
      if (Number.parseInt(await this.git.text(["count-objects"])) <= most || await this.#scanner.busy()) return false;
      await this.git.raw(["-c", "core.fsync=all", "repack", "-d", "-l", "-q"]);
      return true;
    });
  }

  async #sortOutside(commit: string, now: number) {
    const { changes, unsupported } = await this.#scanner.scan(commit);
    const before = this.#firstSeen;
    this.#firstSeen = new Map(changes.map((c) => [changeKey(c), before.get(changeKey(c)) ?? now]));
    const news = [...new Set([...before.keys(), ...this.#firstSeen.keys()])].filter((key) => before.has(key) !== this.#firstSeen.has(key));
    if (news.length) this.#emit({ operation: "outside", paths: [...new Set(news.flatMap(keyPaths))] });
    const hold = (list: OutsideChange[], reason: HeldChange["reason"]) => list.map((c): HeldChange => ({ ...c, reason }));
    const kept = changes.filter((c) => c.change !== "deleted");
    const shown = kept.filter((c) => visible(c.path) && (c.from === null || visible(c.from)));
    const held = [...hold(unsupported, "unsupported"), ...hold(changes.filter((c) => c.change === "deleted"), "deleted"),
      ...hold(kept.filter((c) => !shown.includes(c)), "hidden")];
    if (!this.recordsOutside) return { ready: [], waiting: [], held: [...held, ...hold(shown, "off")] };
    if (shown.length > MANY) return { ready: [], waiting: [], held: [...held, ...hold(shown, "many")] };
    const settled = (c: OutsideChange) => now - this.#firstSeen.get(changeKey(c))! >= SETTLE_MS;
    return { ready: shown.filter(settled), waiting: shown.filter((c) => !settled(c)), held };
  }

  /** Commits the notes Git does not hold yet, when an existing folder becomes a vault. Never changes a note. */
  baseline(actor: Actor): Promise<string | null> {
    return this.#exclusive(async () => {
      const head = await this.#head();
      const fresh = (await this.#scanner.scan(head.parent)).changes.filter((c) => c.change === "added" && visible(c.path));
      if (!fresh.length) return null;
      return this.#record(head, fresh, actor, randomUUID(), { operation: "import", summary: `${fresh.length} ${fresh.length === 1 ? "note" : "notes"}` });
    });
  }

  /** Commits changes that are already on disk, without touching the files. */
  async #record({ branch, parent }: { branch: string; parent: string }, list: OutsideChange[], actor: Actor, requestId: string, about?: Description) {
    const modes = new Map((await this.git.files(parent)).map((f) => [f.path, f.mode]));
    const changing = () => new VaultError("REVISION_CONFLICT", "A file is still changing. Try again.");
    let files = list.filter((c) => c.blob !== null);
    if (files.length > MANY) { // one process for many files. Git reads one name per line, so unusual names go below
      const plain = files.filter((c) => !/^"|[\r\n]/.test(c.path));
      files = files.filter((c) => /^"|[\r\n]/.test(c.path));
      for (let i = 0; i < plain.length; i += 1000) {
        const batch = plain.slice(i, i + 1000);
        const ids = (await this.git.text(["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: batch.map((c) => `${c.path}\n`).join("") })).split("\n");
        if (!batch.every((c, n) => ids[n] === c.blob)) throw changing();
      }
    }
    for (let i = 0; i < files.length; i += 8)
      await Promise.all(files.slice(i, i + 8).map(async (c) => {
        const bytes = await readOrNull(join(this.root, c.path));
        if (!bytes || blobId(bytes) !== c.blob) throw changing();
        await this.git.raw(["hash-object", "-w", "--no-filters", "--stdin"], { input: bytes });
      }));
    const changes = list.flatMap((c): Change[] => [
      ...(c.from === null ? [] : [{ path: c.from, blob: null }]),
      c.blob === null ? { path: c.path, blob: null } : { path: c.path, mode: modes.get(c.from ?? c.path) ?? "100644", blob: c.blob },
    ]);
    const [only] = list;
    const summary = list.length > 1 ? `${list.length} changes` : `${only!.change} ${only!.from === null ? "" : `${only!.from} to `}${only!.path}`;
    const commit = await this.#buildCommit(parent, changes, actor, requestId, about ?? { operation: "record", summary });
    await this.#onStep("objects");
    const entry: ItemEntry = { id: randomUUID(), action: "record", kind: "note", branch, parent, commit, from: "", to: "", inode: null, trash: null, paths: changes.map((c) => c.path), actor: who(actor) };
    await this.#writeJournal(entry);
    await this.#onStep("journal");
    await this.#finish(entry);
    return commit;
  }

  async save(request: SaveRequest): Promise<SaveResult> {
    if (request.bytes.length > MAX_NOTE_BYTES) throw tooLarge();
    return this.#exclusive(() => this.#save(request, request.expected === null ? "create" : "edit"));
  }

  /** Where an attachment is on disk, and what identifies its present content. */
  async attachment(path: string) {
    const { file, exists } = await locate(this.root, path, "file");
    if (!exists) throw new VaultError("NOT_FOUND", "There is no file at that path.");
    return { file };
  }

  /** The revision that moving or trashing an attachment asks for. */
  async fileRevision(path: string) { return (await this.#examine(path, "file", null)).revision; }

  /** Adds a picture or another file, under its own name or a numbered one. The same file twice is kept once. */
  addFile({ name, bytes, actor, requestId }: Request & { name: string; bytes: Uint8Array }): Promise<{ path: string; revision: string; commit: string | null }> {
    const clean = checkFile(name, bytes);
    return this.#exclusive(async () => {
      let folder = ATTACHMENTS;
      for (let n = 1; ; n++) {
        const path = `${folder}/${numbered(clean, n)}`;
        const { file, exists, clash } = await locate(this.root, path, "file");
        if (clash !== null && !clash.includes("/")) { folder = clash; n--; continue; } // the folder is there with other capitals
        if (exists && (await stat(file)).size === bytes.length && revisionOf(await readFile(file)) === revisionOf(bytes)) return { path, revision: revisionOf(bytes), commit: null };
        // A name that another program just removed is still in the last commit, so it is taken too.
        if (exists || clash !== null || (await this.git.files("HEAD", path)).length) continue;
        const { revision, commit } = await this.#save({ path, expected: null, bytes, actor, requestId }, "attach");
        return { path, revision, commit };
      }
    });
  }

  /** Saves an old version as a new commit. For a note that is gone, `expected` is null. */
  restoreVersion({ version, ...request }: Omit<SaveRequest, "bytes"> & { version: Version }): Promise<SaveResult> {
    return this.#exclusive(async () => {
      const bytes = await this.version(version);
      return this.#save({ ...request, bytes }, "restore", ` from ${version.commit.slice(0, 7)}`);
    });
  }

  /** Makes a folder and any missing parents. Git does not track folders, so there is no commit. */
  createFolder(path: string): Promise<void> {
    return this.#exclusive(async () => {
      await mkdir(await this.#free(path, "folder"), { recursive: true });
      for (let dir = parentOf(path); ; dir = parentOf(dir)) {
        await flush(join(this.root, dir));
        if (!dir) break;
      }
      this.#emit({ operation: "folder", to: path });
    });
  }

  /** Moves or renames a note or a folder with everything in it. Never replaces anything. */
  move(request: ItemRequest & { to: string; /** Also update links, so that each keeps leading to the same file. */ links?: boolean }): Promise<MoveResult> {
    return this.#exclusive(() => this.#move(request));
  }

  async #move({ path, kind, expected, to, links = false, actor, requestId = randomUUID(), reason }: ItemRequest & { to: string; links?: boolean }): Promise<MoveResult> {
    const { inode, files, tracked, ...head } = await this.#examine(path, kind, expected);
    if (to.startsWith(`${path}/`)) throw new VaultError("PATH_INVALID", "A folder cannot be moved into itself.");
    await this.#free(to, kind, path);
    const moved = files.map((f) => ({ ...f, path: to + f.path.slice(path.length) }));
    const commit = files.length ? await this.#buildCommit(head.parent, [...files.map((f) => ({ path: f.path, blob: null })), ...moved], actor, requestId,
      { operation: "move", summary: `${path} to ${to}`, trailers: { From: path, To: to }, reason }) : null;
    await this.#onStep("objects");
    const { entry, left } = links ? await this.#prepareLinks(path, to, head, actor, requestId) : { entry: null, left: [] };
    await this.#onStep("links journal");
    try {
      await this.#run({ id: randomUUID(), action: "move", kind, branch: head.branch, parent: head.parent, commit, from: path, to, inode, trash: null,
        paths: [...files, ...moved].map((f) => f.path), actor: who(actor) });
    } catch (error) {
      if (entry && !(error instanceof VaultError && error.code === "COMMIT_PENDING")) await this.#dropJournal(entry);
      throw error;
    }
    if (!links) return { path: to, commit };
    // The move is made and committed. Whatever happens to the links now, it stands.
    try {
      const updated = entry ? await this.#relink(entry) : [];
      const missed = entry?.files.map((f) => f.path).filter((p) => !updated.includes(p)) ?? [];
      return { path: to, commit, links: { updated, left: [...left.map((p) => movedPath(p, path, to)!), ...missed], pending: false } };
    } catch { return { path: to, commit, links: { updated: [], left: [], pending: true } }; }
  }

  /** Stores the new text of notes that link to an item, and writes down what to do once it has moved. */
  async #prepareLinks(from: string, to: string, { branch, parent }: { branch: string; parent: string }, actor: Actor, requestId: string) {
    const { rewrites, left } = await this.#planLinks(from, to, parent);
    if (!rewrites.length) return { entry: null, left };
    const files: LinksEntry["files"] = [];
    for (const { path, revision, bytes, next } of rewrites) {
      await this.git.raw(["hash-object", "-w", "--no-filters", "--stdin"], { input: next });
      files.push({ path: movedPath(path, from, to)!, old: blobId(bytes), next: blobId(next), oldRevision: revision, newRevision: revisionOf(next) });
    }
    const entry: LinksEntry = { id: randomUUID(), action: "links", branch, from, to, files, actor, requestId };
    await this.#writeJournal(entry);
    return { entry, left };
  }

  /**
   * Updates links after a move, as one commit of its own, so that the history can still follow the moved notes.
   * Can be repeated after an interruption at any point. Notes that changed since are left alone. Returns the notes that were updated.
   */
  async #relink(entry: LinksEntry): Promise<string[]> {
    const { branch, parent } = await this.#head();
    const done: string[] = [];
    // Without the move there is nothing to update.
    if (branch !== entry.branch || !(await this.#find(entry.to)) || await this.#find(entry.from)) { await this.#dropJournal(entry); return done; }
    await this.#onStep("links start");
    const known = new Map((await this.git.files(parent)).map((f) => [f.path, f]));
    const changes: Change[] = [];
    const texts = this.git.blobs(entry.files.map((f) => f.next));
    for (const { path, old, next, oldRevision, newRevision } of entry.files) {
      const { value } = await texts.next();
      const tracked = known.get(path);
      if (tracked?.blob === next) { done.push(path); continue; }
      const at = await locate(this.root, path, "note").catch((e) => { if (e instanceof VaultError) return null; throw e; });
      if (!at?.exists || tracked?.blob !== old) continue;
      const temp = join(dirname(at.file), `.branchmark-${entry.id}.tmp`);
      await rm(temp, { force: true }); // from an interrupted attempt
      const now = await readOrNull(at.file);
      let revision = now && revisionOf(now);
      if (revision === oldRevision) {
        await writeDurably(temp, value as Buffer, (await stat(at.file)).mode & 0o777);
        await this.#onStep("links file");
        const last = await readOrNull(at.file);
        if (last && revisionOf(last) === oldRevision) { await rename(temp, at.file); await flush(dirname(at.file)); revision = newRevision; } else { await rm(temp); revision = null; }
      }
      if (revision !== newRevision) continue;
      changes.push({ path, mode: tracked.mode, blob: next });
      done.push(path);
    }
    await this.#onStep("links swap");
    if (changes.length) {
      const commit = await this.#buildCommit(parent, changes, entry.actor, entry.requestId,
        { operation: "links", summary: `in ${changes.length} ${changes.length === 1 ? "note" : "notes"} to ${entry.to}`, trailers: { From: entry.from, To: entry.to } });
      await this.git.raw(["update-ref", "-m", "branchmark", branch, commit, parent]);
      this.#emit({ operation: "links", paths: changes.map((c) => c.path), actor: who(entry.actor) });
    }
    await this.#onStep("links ref");
    if (done.length) await this.#matchIndex(branch, done);
    await this.#onStep("links index");
    await this.#dropJournal(entry);
    return done;
  }

  /**
   * Undoes one recorded change as a new commit, and never by losing later work. Without a path, the whole move, deletion or restore is undone.
   * With one, only what happened to that file, from the commit `first` up to `commit`. Later edits are kept if they do not overlap.
   */
  undo({ commit, path, first = commit, actor, requestId = randomUUID() }: Request & { commit: string; path?: string; first?: string }): Promise<UndoResult> {
    return this.#exclusive(async () => {
      await checkCommit(this.git, commit);
      await checkCommit(this.git, first);
      if (first !== commit && !(await this.git.isAncestor(first, commit))) throw new VaultError("INVALID_INPUT", "Those changes are in the wrong order.");
      const change = await recorded(this.git, commit);
      const before = `${first}^1`;
      const cannot = () => new VaultError("PRECONDITION_FAILED", "This change cannot be undone in one step.");
      const undoes = { actor, requestId };
      if (path === undefined) {
        if (change.operation === "moved" && change.from !== null && change.to !== null) return this.#moveBack(change.to, change.from, undoes);
        if (change.operation === "deleted" && change.from !== null) return this.#bringBack(change.from, commit, before, undoes);
        if (change.operation === "restored" && change.to !== null) return this.#takeAway(change.to, commit, undoes);
        throw cannot();
      }
      if (!visible(path)) throw new VaultError("PATH_INVALID", "Hidden files cannot be changed here.");
      const renamed = first === commit ? change.files.find((f) => f.path === path && f.from !== null) : undefined;
      if (renamed) return this.#moveBack(path, renamed.from!, undoes);
      const [was, became] = [await this.git.blobAt(before, path), await this.git.blobAt(commit, path)];
      if (was === became) throw new VaultError("NOT_FOUND", "That change did nothing to this file.");
      if (was === null) return this.#takeAway(path, commit, undoes);
      if (became === null) return this.#bringBack(path, commit, before, undoes);
      return this.#withoutChange(path, was, became, commit, undoes);
    });
  }

  async #kindAt(path: string): Promise<Kind> {
    const found = await this.#find(path);
    if (!found) throw new VaultError("NOT_FOUND", `${basename(path)} is no longer where this change left it.`);
    const kind = found.isDirectory() ? "folder" : kindOf(path);
    return kind;
  }

  async #moveBack(path: string, to: string, request: Request): Promise<UndoResult> {
    const kind = await this.#kindAt(path);
    const { revision } = await this.#examine(path, kind, null);
    const { commit } = await this.#move({ path, kind, expected: revision, to, links: true, ...request });
    return { path: to, commit };
  }

  /** Moves something that a change added to the trash, if it is still as that change left it. */
  async #takeAway(path: string, commit: string, request: Request): Promise<UndoResult> {
    const kind = await this.#kindAt(path);
    const { revision, tree, tracked } = await this.#examine(path, kind, null);
    if (await this.git.blobAt(commit, path) !== await this.git.blobAt("HEAD", path) || tree.files.some((f) => !Object.hasOwn(tracked, f.path)))
      throw new VaultError("REVISION_CONFLICT", `${basename(path)} changed since then. Delete it yourself if you no longer want it.`);
    const { commit: made } = await this.#trashItem({ path, kind, expected: revision, ...request });
    return { path: null, commit: made };
  }

  /** Puts back what a change deleted: from the trash if it is still there, or else what Git holds of it. */
  async #bringBack(path: string, commit: string, before: string, request: Request): Promise<UndoResult> {
    const kept = (await this.#trash.list()).find((t) => t.commit === commit && t.path === path);
    if (kept) return this.#restoreItem(kept, kept.id, request);
    const files = (await this.git.files(before, path)).filter((f) => f.mode !== "160000");
    if (!files.length) throw new VaultError("NOT_FOUND", "There is nothing left of it to put back.");
    const kind = files[0]!.path === path ? kindOf(path) : "folder";
    const inside = files.map((f) => ({ ...f, path: f.path.slice(path.length + 1) }));
    return this.#restoreItem({ id: "", path, kind, deletedAt: "", deletedBy: "", userId: null, commit, tree: treeOf(inside), tracked: Object.fromEntries(inside.map((f) => [f.path, f.mode])) }, null, request);
  }

  /** Takes one change out of a file, keeping what came after it. */
  async #withoutChange(path: string, was: string, became: string, commit: string, request: Request): Promise<UndoResult> {
    const { file, exists } = await locate(this.root, path, kindOf(path));
    if (!exists) throw new VaultError("NOT_FOUND", `${basename(path)} is no longer where this change left it.`);
    const now = await readFile(file);
    let bytes: Uint8Array = (await this.git.raw(["cat-file", "blob", was])).stdout;
    if (blobId(now) !== became) {
      const overlap = new VaultError("REVISION_CONFLICT", "Later edits touch the same lines, so this change cannot be undone by itself. Use the note's history to go back to an earlier version.");
      if (!isNote(path) || now.length > MAX_NOTE_BYTES) throw overlap;
      const parts = [now, (await this.git.raw(["cat-file", "blob", became])).stdout, bytes];
      const names = parts.map(() => join(this.#work, randomUUID()));
      try {
        for (const [i, part] of parts.entries()) await writeDurably(names[i]!, part, 0o600);
        const merged = await this.git.raw(["merge-file", "-p", "-q", ...names], { okCodes: Array.from({ length: 256 }, (_, i) => i) });
        if (merged.code) throw overlap;
        bytes = merged.stdout;
      } finally { for (const name of names) await rm(name, { force: true }); }
    }
    if (isNote(path) && bytes.length > MAX_NOTE_BYTES) throw tooLarge();
    const saved = await this.#save({ path, expected: revisionOf(now), bytes, ...request }, "restore", ` without ${commit.slice(0, 7)}`, kindOf(path));
    if (!saved.changed) throw new VaultError("PRECONDITION_FAILED", "This change is already undone.");
    return { path, commit: saved.commit };
  }

  /** Deletes a note or folder, keeping all that is needed to restore it. */
  trash(request: ItemRequest): Promise<ItemResult & { id: string }> { return this.#exclusive(() => this.#trashItem(request)); }

  async #trashItem({ path, kind, expected, actor, requestId = randomUUID(), reason }: ItemRequest): Promise<ItemResult & { id: string }> {
    const { file, inode, files, tracked, tree, branch, parent } = await this.#examine(path, kind, expected);
    const id = randomUUID();
    const commit = files.length ? await this.#buildCommit(parent, files.map((f) => ({ path: f.path, blob: null })), actor, requestId,
      { operation: "trash", summary: path, trailers: { From: path }, reason }) : null;
    try {
      await this.#trash.stage({ id, path, kind, deletedAt: new Date().toISOString(), deletedBy: actor.name, userId: actor.userId ?? null, commit, tree, tracked }, file);
    } catch (error) {
      await this.#trash.unstage(id);
      throw error;
    }
    await this.#onStep("objects");
    await this.#run({ id, action: "trash", kind, branch, parent, commit, from: path, to: sibling(path, `.branchmark-${id}.tmp`), inode, trash: id,
      paths: files.map((f) => f.path), actor: who(actor) });
    return { path, commit, id };
  }

  /** Puts a deleted note or folder back where it was, if nothing is there now. */
  restoreTrash({ id: trash, actor, requestId = randomUUID() }: Request & { id: string }): Promise<ItemResult> {
    return this.#exclusive(async () => this.#restoreItem(await this.#trash.read(trash), trash, { actor, requestId }));
  }

  /** Builds a deleted item again. `trash` is its place in the trash, if it is there. */
  async #restoreItem(item: TrashItem, trash: string | null, { actor, requestId = randomUUID() }: Request): Promise<ItemResult> {
    const { path, kind, tree, tracked } = item;
    await this.#free(path, kind);
    const { branch, parent } = await this.#head();
    const files = tree.files.filter((f) => Object.hasOwn(tracked, f.path))
      .map((f) => ({ path: f.path ? `${path}/${f.path}` : path, mode: tracked[f.path]!, blob: f.blob }));
    const commit = files.length ? await this.#buildCommit(parent, files, actor, requestId, { operation: "restore", summary: path, trailers: { To: path } }) : null;
    await this.#onStep("objects");
    const id = randomUUID();
    await this.#run({ id, action: "restore", kind, branch, parent, commit, from: sibling(path, `.branchmark-${id}.tmp`), to: path, inode: null, trash,
      paths: files.map((f) => f.path), actor: who(actor) }, item);
    return { path, commit };
  }

  #dirty(what: string, details?: Record<string, unknown>) {
    return new VaultError("REPO_DIRTY", `${what} ${this.recordsOutside ? "It is recorded once it stops changing, or when you accept it." : "This vault does not record such changes by itself, so someone has to accept it in the web app first."}`, details);
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(async () => {
      const unlock = await waitForLock(this.#lock, MAX_WAIT_MS);
      try { await this.#recover(); return await work(); } finally { unlock(); }
    });
    this.#tail = run.catch(() => {});
    return run;
  }

  async #head() {
    return { branch: await this.git.text(["symbolic-ref", "HEAD"]), parent: await this.git.text(["rev-parse", "--verify", "HEAD^{commit}"]) };
  }

  /** Reads an item in full, and checks it against the caller's revision and the last commit. */
  async #examine(path: string, kind: Kind, expected: string | null) {
    const { file, exists } = await locate(this.root, path, kind);
    if (!exists) throw new VaultError("NOT_FOUND", `There is no ${kind} at that path.`);
    const inode = String((await lstat(file, { bigint: true })).ino);
    const tree = await snapshot(file);
    let revision = treeRevision(tree);
    if (kind !== "folder") {
      const bytes = await readFile(file);
      if (blobId(bytes) !== tree.files[0]?.blob) throw new VaultError("REVISION_CONFLICT", `The ${kind} is changing. Try again.`);
      revision = revisionOf(bytes);
    }
    if (expected !== null && expected !== revision)
      throw new VaultError("REVISION_CONFLICT", `The ${kind} changed since you looked at it. Check it again first.`, { revision });
    const head = await this.#head();
    const files = await this.git.files(head.parent, path);
    const onDisk = new Map(tree.files.map((f) => [f.path ? `${path}/${f.path}` : path, f]));
    const changed = files.filter((f) => onDisk.get(f.path)?.blob !== f.blob || (onDisk.get(f.path)?.type === "link") !== (f.mode === "120000"));
    if (changed.length)
      throw this.#dirty("Something here was changed outside Branchmark.", { paths: changed.map((f) => f.path) });
    const tracked: Record<string, string> = Object.fromEntries(files.map((f) => [f.path.slice(path.length + 1), f.mode]));
    return { file, inode, tree, revision, files, tracked, ...head };
  }

  /** Checks that nothing uses a path yet. `self` may differ from it only by capitals or accents. */
  async #free(path: string, kind: Kind, self?: string) {
    if (kind === "folder" && isNote(path)) throw new VaultError("PATH_INVALID", "A folder name cannot end in .md.");
    const { file, exists, clash } = await locate(this.root, path, kind);
    if (exists) throw alreadyThere();
    if (clash !== null && clash !== self)
      throw new VaultError("ALREADY_EXISTS", "A name there differs only by capitals or accents.", { path: clash });
    if ((await this.git.files("HEAD", path)).length)
      throw this.#dirty("Something at that path was removed outside Branchmark.");
    return file;
  }

  /** Records, performs and commits a move, trash or restore. */
  async #run(entry: ItemEntry, item?: TrashItem) {
    const [from, to] = [join(this.root, entry.from), join(this.root, entry.to)];
    let moved = false;
    try {
      await mkdir(dirname(to), { recursive: true });
      await this.#writeJournal(entry);
      await this.#onStep("journal");
      if (item) {
        await this.#trash.rebuild(item, this.git, from);
        await this.#onStep("temp");
      }
      // On some disks the new name already "exists" when only its capitals change.
      const renamed = entry.action === "move" && (await locate(this.root, entry.to, entry.kind)).clash === entry.from;
      if (entry.kind !== "folder" && entry.action !== "trash" && !renamed) {
        // A link never replaces a file, unlike a rename.
        await link(from, to).catch((e: NodeJS.ErrnoException) => { throw e.code === "EEXIST" ? alreadyThere() : e; });
        moved = true;
        await this.#onStep("link");
        await rm(from);
      } else {
        if (!renamed && await lstat(to).catch(() => null)) throw alreadyThere();
        await rename(from, to);
        moved = true;
      }
    } catch (error) {
      if (moved) throw new VaultError("COMMIT_PENDING", "The change is only partly made. It will be finished first next time.", { cause: String(error) });
      await this.#cancel(entry);
      throw error;
    }
    if (entry.action === "trash" && !(await this.#trashMatches(entry))) {
      await this.#putBack(entry);
      throw new VaultError("REVISION_CONFLICT", "Something changed while it was being deleted, so it was put back. Check it again first.");
    }
    await flush(dirname(to));
    await flush(dirname(from));
    await this.#onStep("swap");
    try {
      await this.#finish(entry);
    } catch (cause) {
      throw new VaultError("COMMIT_PENDING", "The change is made, but its commit is still pending.", { cause: String(cause) });
    }
  }

  async #trashMatches(entry: ItemEntry) {
    return sameTree(await snapshot(join(this.root, entry.to)), (await this.#trash.read(entry.id, true)).tree);
  }

  async #putBack(entry: ItemEntry) {
    if (await this.#find(entry.from))
      throw new VaultError("COMMIT_PENDING", "An interrupted deletion needs your review before anything else can change.", { path: entry.from });
    await rename(join(this.root, entry.to), join(this.root, entry.from));
    await flush(dirname(join(this.root, entry.from)));
    await this.#cancel(entry);
  }

  /** The item with exactly this name, if any. */
  async #find(path: string) {
    const folder = parentOf(path);
    if (folder && !(await locate(this.root, folder, "folder")).exists) return null;
    const names = await readdir(join(this.root, folder));
    return names.includes(basename(path)) ? lstat(join(this.root, path), { bigint: true }) : null;
  }

  /** Drops an operation that changed nothing. */
  async #cancel(entry: ItemEntry) {
    if (entry.action === "restore") await rm(join(this.root, entry.from), { recursive: true, force: true }); // only rebuilt copies
    if (entry.action === "trash") await this.#trash.unstage(entry.id);
    await this.#dropJournal(entry);
  }

  async #recoverItem(entry: ItemEntry) {
    const head = await this.git.text(["rev-parse", "--verify", `${entry.branch}^{commit}`]);
    if (entry.commit ? await this.git.isAncestor(entry.commit, head) : entry.action === "trash" && await this.#trash.has(entry.id))
      return this.#close(entry);
    if (entry.action === "record") return this.#cancel(entry); // the files are untouched, so the next scan finds them again
    const [from, to] = [await this.#find(entry.from), await this.#find(entry.to)];
    const linked = from !== null && to !== null && from.ino === to.ino;
    // With both gone, the staged copies are the last ones, so finish the deletion instead of dropping them.
    const gone = entry.action === "trash" && !from && !to;
    if (!gone && (!to || (from && !linked && String(to.ino) !== entry.inode))) return this.#cancel(entry);
    if (entry.commit && head !== entry.parent)
      throw new VaultError("COMMIT_PENDING", "An interrupted change needs your review before anything else can change.", { path: entry.to });
    if (linked) await rm(join(this.root, entry.from));
    if (entry.action === "trash" && !gone && !(await this.#trashMatches(entry))) return this.#putBack(entry);
    await this.#finish(entry);
  }

  async #save({ path, expected, bytes, actor, requestId = randomUUID(), reason }: SaveRequest, operation: string, note = "", kind: Kind = operation === "attach" ? "file" : "note"): Promise<SaveResult> {
    const { file, exists, clash } = await locate(this.root, path, kind);
    if (clash !== null) throw new VaultError("ALREADY_EXISTS", "A name there differs only by capitals or accents.", { path: clash });
    const before = exists ? await readOrNull(file) : null;
    const oldRevision = before && revisionOf(before);
    this.#assertExpected(expected, oldRevision);

    const { branch, parent } = await this.#head();
    const newRevision = revisionOf(bytes);
    if (oldRevision === newRevision) return { changed: false, revision: newRevision, commit: parent };
    const tracked = (await this.git.files(parent, path)).find((f) => f.path === path);
    if ((tracked?.blob ?? null) !== (before && blobId(before)))
      throw this.#dirty("This note was changed outside Branchmark.");

    // Everything Git needs is stored before the note is touched.
    const blob = await this.git.text(["hash-object", "-w", "--no-filters", "--stdin"], { input: bytes });
    const commit = await this.#buildCommit(parent, [{ path, mode: tracked?.mode ?? "100644", blob }], actor, requestId, { operation, summary: path + note, reason });
    await this.#onStep("objects");

    const id = randomUUID();
    const entry: SaveEntry = {
      id, path, branch, parent, commit, blob, oldRevision, newRevision, temp: `.branchmark-${id}.tmp`, actor: who(actor),
    };
    await mkdir(dirname(file), { recursive: true });
    await this.#writeJournal(entry);
    await this.#onStep("journal");

    const temp = join(dirname(file), entry.temp);
    let swapped = false;
    try {
      const mode = before ? (await stat(file)).mode & 0o777 : 0o644;
      await writeDurably(temp, bytes, mode);
      await this.#onStep("temp");
      const now = await readOrNull(file);
      this.#assertExpected(expected, now && revisionOf(now));
      if (before) {
        await rename(temp, file);
        swapped = true;
      } else {
        await link(temp, file).catch((e: NodeJS.ErrnoException) => {
          if (e.code === "EEXIST") throw new VaultError("ALREADY_EXISTS", "Something already exists at that path.");
          throw e;
        });
        swapped = true;
        await rm(temp);
      }
    } catch (error) {
      if (!swapped) await this.#close(entry); // the note was never touched, so cancel
      throw error;
    }
    await flush(dirname(file));
    await this.#onStep("swap");

    try {
      await this.#finish(entry);
    } catch (cause) {
      throw new VaultError("COMMIT_PENDING", "The note is saved, but its commit is still pending.", { revision: newRevision, cause: String(cause) });
    }
    return { changed: true, revision: newRevision, commit };
  }

  #assertExpected(expected: string | null, actual: string | null) {
    if (expected === actual) return;
    if (expected === null) throw new VaultError("ALREADY_EXISTS", "A note already exists at that path.");
    if (actual === null) throw new VaultError("NOT_FOUND", "There is no note at that path.");
    throw new VaultError("REVISION_CONFLICT", "The note changed since you read it. Read it again and reapply your edit.", { revision: actual });
  }

  /** Builds a commit that changes exactly these paths. Nothing points to it yet. */
  async #buildCommit(parent: string, changes: Change[], actor: Actor, requestId: string, { operation, summary, trailers = {}, reason }: Description) {
    const index = join(this.#work, randomUUID());
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.git.raw(["read-tree", parent], { env });
      await this.git.raw(["update-index", "-z", "--index-info"], { env, input: indexLines(changes) });
      const tree = await this.git.text(["write-tree"], { env });
      const changed = (await this.git.raw(["diff-tree", "-r", "-z", "--name-only", "--no-renames", parent, tree])).stdout.toString().split("\0").filter(Boolean);
      const wanted = new Set(changes.map((c) => c.path));
      if (changed.length !== wanted.size || !changed.every((path) => wanted.has(path)))
        throw new VaultError("IO_ERROR", "The commit would include unrelated changes.");
      const clean = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
      const source = actor.kind === "mcp" ? `mcp (${clean(actor.name)})` : actor.kind;
      const lines = [`Actor: ${clean(actor.kind)}/${clean(actor.name)}`, ...(actor.userId ? [`User: ${clean(actor.userId)}`] : []),
        `Request: ${clean(requestId)}`, `Operation: ${operation}`, ...Object.entries(trailers).map(([k, v]) => `${k}: ${JSON.stringify(v)}`),
        ...(reason?.trim() ? [`Reason: ${clean(reason).trim()}`] : [])];
      const message = `${source}: ${operation} ${clean(summary)}\n\n${lines.map((l) => `Branchmark-${l}\n`).join("")}`;
      const author = { GIT_AUTHOR_NAME: clean(actor.name).replace(/[<>]/g, "") || "Branchmark", GIT_AUTHOR_EMAIL: `${actor.kind}@branchmark.invalid`,
        GIT_COMMITTER_NAME: "Branchmark", GIT_COMMITTER_EMAIL: "app@branchmark.invalid" };
      return await this.git.text(["commit-tree", tree, "-p", parent], { env: author, input: message });
    } finally {
      await rm(index, { force: true });
    }
  }

  /** Moves the branch to the prepared commit, then tidies up. Safe to repeat. */
  async #finish(entry: JournalEntry) {
    if (entry.commit) await this.git.raw(["update-ref", "-m", "branchmark", entry.branch, entry.commit, entry.parent]);
    const actor = entry.actor ?? null;
    if (!("action" in entry)) this.#emit({ operation: "save", from: entry.oldRevision && entry.path, to: entry.path, revision: entry.newRevision, actor });
    else if (entry.action === "record") this.#emit({ operation: "record", paths: entry.paths, actor });
    else this.#emit({ operation: entry.action, from: entry.action === "restore" ? null : entry.from, to: entry.action === "trash" ? null : entry.to, actor });
    await this.#onStep("ref");
    await this.#close(entry);
  }

  async #close(entry: JournalEntry) {
    const paths = "action" in entry ? entry.paths : [entry.path];
    if (paths.length) await this.#matchIndex(entry.branch, paths);
    await this.#onStep("index");
    if (!("action" in entry)) await rm(join(dirname(join(this.root, entry.path)), entry.temp), { force: true });
    else if (entry.action === "trash") {
      await this.#trash.keep(entry.id); // before the last copy in the vault goes
      await this.#onStep("kept");
      await rm(join(this.root, entry.to), { recursive: true, force: true });
    } else if (entry.trash) {
      await this.#trash.discard(entry.trash);
      await this.#onStep("kept");
    }
    await this.#dropJournal(entry);
  }

  /** The normal index only matters to other Git tools, so match HEAD for these paths. */
  async #matchIndex(branch: string, paths: string[]) {
    const files = new Map<string, GitFile>((await this.git.files(branch, paths.length === 1 ? paths[0] : undefined)).map((f) => [f.path, f]));
    await this.git.raw(["update-index", "-z", "--index-info"], { input: indexLines(paths.map((path) => files.get(path) ?? { path, blob: null })) }).catch(() => {});
  }

  async #dropJournal(entry: { id: string }) {
    await rm(join(this.#pending, `${entry.id}.json`), { force: true });
    await flush(this.#pending);
  }

  async #writeJournal(entry: JournalEntry | LinksEntry) {
    const draft = join(this.#work, `${entry.id}.json`);
    await writeDurably(draft, JSON.stringify(entry), 0o600);
    await rename(draft, join(this.#pending, `${entry.id}.json`));
    await flush(this.#pending);
  }

  /** Completes or cancels interrupted changes by comparing the disk and the branch with the journal. */
  async #recover() {
    const entries: (JournalEntry | LinksEntry)[] = [];
    for (const name of await readdir(this.#pending)) if (name.endsWith(".json")) entries.push(JSON.parse(await readFile(join(this.#pending, name), "utf8")));
    const isLinks = (e: JournalEntry | LinksEntry): e is LinksEntry => "action" in e && e.action === "links";
    for (const entry of entries.sort((a, b) => Number(isLinks(a)) - Number(isLinks(b)))) { // links come after their move
      if (isLinks(entry)) { await this.#relink(entry); continue; }
      if ("action" in entry) { await this.#recoverItem(entry); continue; }
      const head = await this.git.text(["rev-parse", "--verify", `${entry.branch}^{commit}`]);
      if (await this.git.isAncestor(entry.commit, head)) { await this.#close(entry); continue; }
      const now = await readOrNull((await locate(this.root, entry.path, kindOf(entry.path))).file);
      const revision = now && revisionOf(now);
      if (head === entry.parent && revision === entry.newRevision) await this.#finish(entry);
      else if (head === entry.parent && revision === entry.oldRevision) await this.#close(entry);
      else throw new VaultError("COMMIT_PENDING", "An interrupted save needs your review before anything else can change.", { path: entry.path });
    }
  }
}

/** Input for update-index. Removals come first, so a file can take a removed folder's name. */
const indexLines = (changes: Change[]) => [...changes].sort((a, b) => Number(a.blob !== null) - Number(b.blob !== null))
  .map((c) => (c.blob === null ? `0 ${"0".repeat(40)}\t${c.path}\0` : `${c.mode} ${c.blob}\t${c.path}\0`)).join("");

/** A folder as Git holds it, in the order snapshot() lists it. Git keeps no other permissions than whether a file can be run. */
function treeOf(files: GitFile[]): Snapshot {
  const tree: Snapshot = { folders: [], files: [] };
  const visit = (path: string, inside: GitFile[]) => {
    const own = inside.find((f) => f.path === path);
    if (own) { tree.files.push({ path, type: own.mode === "120000" ? "link" : "file", mode: own.mode === "120000" ? 0 : own.mode === "100755" ? 0o755 : 0o644, blob: own.blob }); return; }
    tree.folders.push(path);
    const start = path ? path.length + 1 : 0;
    const names = Map.groupBy(inside, (f) => f.path.slice(start).split("/")[0]!);
    for (const name of [...names.keys()].sort()) visit(path ? `${path}/${name}` : name, names.get(name)!);
  };
  visit("", files);
  return tree;
}
