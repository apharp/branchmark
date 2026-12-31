import { chmodSync, rmSync } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parse } from "yaml";
import { decodeNote } from "../edits/changeset.ts";
import { checkPath, isHidden, isNote } from "../vault/paths.ts";
import { MAX_NOTE_BYTES, revisionOf, type VaultEvent } from "../vault/vault.ts";

export interface SearchRequest { query: string; /** Only notes below this folder. */ folder?: string; limit?: number; offset?: number }
export interface SearchResult {
  path: string;
  /** The note's revision when it was indexed. */
  revision: string;
  snippet: string;
  /** Matching parts of the snippet, as start and end offsets. */
  matches: [number, number][];
}

/** Raise when the tables or their contents change. An index from another version is rebuilt. */
const VERSION = 1;
const SCHEMA = `
  CREATE TABLE notes (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, stamp TEXT NOT NULL, revision TEXT NOT NULL) STRICT;
  CREATE VIRTUAL TABLE words USING fts5(name, folder, headings, tags, body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
  PRAGMA user_version = ${VERSION};
`;
const WEIGHTS = "10.0, 3.0, 5.0, 5.0, 1.0"; // in column order
/** Private characters that mark matches inside a snippet. Removed from indexed text. */
const [OPEN, CLOSE] = ["\uE000", "\uE001"];
/** Longer properties are not read for tags, because parsing them holds up the server. */
const MAX_YAML = 100_000;
/** How long to trust the index before comparing it with the disk again. Catches changes nothing reported. */
const RECHECK_MS = 30_000;

/** Full-text search over one vault. It can be deleted at any time and is rebuilt from the notes. */
export class SearchIndex {
  #root: string;
  #file: string;
  #db: DatabaseSync;
  #tail: Promise<unknown> = Promise.resolve();
  /** Notes to look at again, or everything. */
  #stale: Set<string> | "all" = "all";
  #checked = 0;
  #closed = false;

  constructor(root: string, state: string) {
    this.#root = root;
    this.#file = join(state, "search.sqlite");
    this.#db = this.#open();
  }

  #open(): DatabaseSync {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(this.#file);
      chmodSync(this.#file, 0o600);
      const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
      if (version === VERSION) return db;
      if (version === 0 && !db.prepare("SELECT 1 FROM sqlite_master").get()) { db.exec(SCHEMA); return db; }
    } catch { /* unreadable, so start again below */ }
    db?.close();
    for (const end of ["", "-journal", "-wal", "-shm"]) rmSync(this.#file + end, { force: true });
    db = new DatabaseSync(this.#file);
    chmodSync(this.#file, 0o600);
    db.exec(SCHEMA);
    return db;
  }

  /** Tells the index what changed. The work happens before the next search. */
  note({ operation, to, paths }: VaultEvent) {
    if (operation === "folder") return;
    if (operation === "move" || operation === "trash" || operation === "restore") this.#stale = "all"; // may be a whole folder
    else if (this.#stale !== "all") for (const path of operation === "save" ? [to!] : paths) if (isNote(path)) this.#stale.add(path);
  }

  /** Deletes the index and reads every note again. */
  rebuild(): Promise<void> {
    return this.#exclusive(async () => {
      this.#db.exec("DELETE FROM words; DELETE FROM notes;");
      this.#stale = "all";
      await this.#refresh();
    });
  }

  refresh(): Promise<void> { return this.#exclusive(() => this.#refresh()); }

  search({ query, folder = "", limit = 20, offset = 0 }: SearchRequest): Promise<{ results: SearchResult[]; more: boolean }> {
    return this.#exclusive(async () => {
      if (folder) checkPath(folder, "folder");
      const match = matchExpression(query);
      if (!match) return { results: [], more: false };
      await this.#refresh();
      const rows = this.#db.prepare(`
        SELECT n.path, n.revision, snippet(words, -1, '${OPEN}', '${CLOSE}', '…', 24) AS snippet
        FROM words JOIN notes n ON n.id = words.rowid
        WHERE words MATCH ? AND (? = '' OR substr(n.path, 1, length(?) + 1) = ? || '/')
        ORDER BY bm25(words, ${WEIGHTS}), n.path LIMIT ? OFFSET ?`).all(match, folder, folder, folder, limit + 1, offset) as unknown as { path: string; revision: string; snippet: string }[];
      return { results: rows.slice(0, limit).map((r) => ({ path: r.path, revision: r.revision, ...marked(r.snippet) })), more: rows.length > limit };
    });
  }

  async close() {
    this.#closed = true;
    await this.#tail;
    this.#db.close();
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(() => { if (this.#closed) throw new Error("The search index is closed."); return work(); });
    this.#tail = run.catch(() => {});
    return run;
  }

  async #refresh() {
    const now = Date.now();
    const stale = this.#stale === "all" || now - this.#checked > RECHECK_MS || now < this.#checked ? "all" : this.#stale;
    if (stale !== "all" && !stale.size) return;
    this.#stale = new Set(); // changes from here on are looked at next time
    try {
      const known = this.#db.prepare("SELECT stamp FROM notes WHERE path = ?");
      const gone: string[] = [];
      let changed: string[] = [];
      if (stale === "all") {
        const disk = await this.#walk();
        for (const { path, stamp } of this.#db.prepare("SELECT path, stamp FROM notes").all() as { path: string; stamp: string }[]) {
          if (!disk.has(path)) gone.push(path);
          else if (disk.get(path) === stamp) disk.delete(path);
        }
        changed = [...disk.keys()];
      } else for (const path of stale) {
        const stamp = await this.#stamp(path);
        if (stamp === null) gone.push(path);
        else if ((known.get(path) as { stamp: string } | undefined)?.stamp !== stamp) changed.push(path);
      }
      this.#write(gone, []);
      for (let i = 0; i < changed.length && !this.#closed; i += 64) {
        const batch = changed.slice(i, i + 64);
        const read = await Promise.all(batch.map((path) => this.#read(path)));
        this.#write(batch.filter((_, n) => !read[n]), read.filter((r) => r !== null));
      }
      if (stale === "all") this.#checked = now;
    } catch (error) {
      this.#stale = "all";
      throw error;
    }
  }

  #write(gone: string[], notes: Entry[]) {
    if (!gone.length && !notes.length) return;
    this.#db.exec("BEGIN");
    try {
      const find = this.#db.prepare("SELECT id FROM notes WHERE path = ?");
      const drop = [this.#db.prepare("DELETE FROM words WHERE rowid = ?"), this.#db.prepare("DELETE FROM notes WHERE id = ?")];
      for (const path of [...gone, ...notes.map((n) => n.path)]) {
        const row = find.get(path) as { id: number } | undefined;
        if (row) for (const statement of drop) statement.run(row.id);
      }
      const add = this.#db.prepare("INSERT INTO notes (path, stamp, revision) VALUES (?, ?, ?)");
      const words = this.#db.prepare("INSERT INTO words (rowid, name, folder, headings, tags, body) VALUES (?, ?, ?, ?, ?, ?)");
      for (const n of notes) {
        const { lastInsertRowid } = add.run(n.path, n.stamp, n.revision);
        const slash = n.path.lastIndexOf("/");
        words.run(lastInsertRowid, n.path.slice(slash + 1).replace(/\.md$/i, ""), n.path.slice(0, Math.max(0, slash)), n.headings, n.tags, n.body);
      }
      this.#db.exec("COMMIT");
    } catch (error) { this.#db.exec("ROLLBACK"); throw error; }
  }

  /** Every visible note and its stamp. Links are not followed. */
  async #walk() {
    const found = new Map<string, string>();
    const visit = async (folder: string) => {
      const entries = (await readdir(join(this.#root, folder), { withFileTypes: true }).catch(gone) ?? []).filter((e) => !isHidden(e.name));
      const at = (name: string) => (folder ? `${folder}/${name}` : name);
      const notes = entries.filter((e) => e.isFile() && isNote(e.name)).map((e) => at(e.name));
      const stamps = await Promise.all(notes.map((path) => this.#stamp(path)));
      notes.forEach((path, i) => { if (stamps[i]) found.set(path, stamps[i]); });
      for (const entry of entries) if (entry.isDirectory()) await visit(at(entry.name));
    };
    await visit("");
    return found;
  }

  async #stamp(path: string): Promise<string | null> {
    if (!isNote(path) || path.split("/").some(isHidden)) return null;
    const stat = await lstat(join(this.#root, path), { bigint: true }).catch(gone);
    return stat?.isFile() ? [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join() : null;
  }

  async #read(path: string): Promise<Entry | null> {
    const stamp = await this.#stamp(path); // taken first, so a change during the read is noticed next time
    if (!stamp) return null;
    const empty = { path, stamp, revision: "", headings: "", tags: "", body: "" };
    if (Number(stamp.split(",")[1]) > MAX_NOTE_BYTES) return empty; // still found by name
    const bytes = await readFile(join(this.#root, path)).catch(gone);
    if (!bytes) return null;
    const revision = revisionOf(bytes);
    let body: string;
    try { body = decodeNote(bytes).text.replace(/[\uE000\uE001]/g, " "); } catch { return { ...empty, revision }; }
    return { path, stamp, revision, body, tags: tagsOf(body), headings: [...body.matchAll(/^ {0,3}#{1,6}[ \t]+(.+)$/gm)].map((m) => m[1]).join("\n") };
  }
}

interface Entry { path: string; stamp: string; revision: string; headings: string; tags: string; body: string }

const gone = (e: NodeJS.ErrnoException) => { if (e.code === "ENOENT" || e.code === "ENOTDIR") return null; throw e; };

/** Every word must match, by its start. "Quoted words" must appear together and whole. Nothing else is special. */
export function matchExpression(query: string): string {
  return [...query.matchAll(/"([^"]*)"?|[^\s"]+/g)]
    .map(([all, phrase]) => ({ text: (phrase ?? all).replaceAll("\0", " "), prefix: phrase === undefined }))
    .filter(({ text }) => /[\p{L}\p{N}]/u.test(text))
    .map(({ text, prefix }) => `"${text}"${prefix ? "*" : ""}`).join(" ");
}

function tagsOf(text: string): string {
  const yaml = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  if (!yaml || yaml.length > MAX_YAML) return "";
  try {
    const { tags, tag } = (parse(yaml, { logLevel: "silent" }) ?? {}) as { tags?: unknown; tag?: unknown };
    return [tags, tag].flat().filter((t) => typeof t === "string" || typeof t === "number").join(" ");
  } catch { return ""; }
}

function marked(raw: string): { snippet: string; matches: [number, number][] } {
  let snippet = "";
  const matches: [number, number][] = [];
  for (const part of raw.replace(/\s+/g, " ").split(/([\uE000\uE001])/)) {
    if (part === OPEN) matches.push([snippet.length, snippet.length]);
    else if (part === CLOSE) matches.at(-1)![1] = snippet.length;
    else snippet += part;
  }
  return { snippet, matches };
}
