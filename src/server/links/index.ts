import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { decodeNote } from "../edits/changeset.ts";
import { linksBounded } from "../edits/bounded.ts";
import { VaultError } from "../errors.ts";
import { checkPath, fold, isHidden, isNote } from "../vault/paths.ts";
import { MAX_NOTE_BYTES, revisionOf } from "../vault/vault.ts";
import { tagKey } from "../../shared/tags.ts";
import { Names, movedPath } from "./names.ts";
import type { Connections, NoteLink } from "./parse.ts";

/** One line of a note with a link in it. */
export interface LinkLine { /** Counted from 1. */ line: number; text: string }
export interface Backlink { path: string; lines: LinkLine[] }
/** What a note links to. The path is null when the link leads to no file. */
export interface Outgoing { path: string | null; /** The link's target as it is written the first time. */ written: string; lines: LinkLine[] }
export interface BrokenLink extends LinkLine { path: string; kind: NoteLink["kind"]; /** The file it names, as a path. */ target: string }
export interface Suggestion { path: string; /** What to write between the brackets. */ text: string }

/** New text for notes whose links would otherwise lead elsewhere. */
export interface Rewrite { /** The note's path before the move. */ path: string; revision: string; bytes: Uint8Array; next: Uint8Array }
export interface Plan { rewrites: Rewrite[]; /** Notes with links that cannot be updated. */ left: string[] }

interface Entry { stamp: string; revision: string; /** Null when the note's links could not be worked out. */ links: NoteLink[] | null; tags: string[] }
/** A tag, or one above it such as `project` for `project/house`. */
export interface TagInfo { /** As it is most often written. */ tag: string; /** How many notes have it or one below it. */ notes: number }

const BATCH = 64;
/** How long one batch of notes may take. A note that takes longer has no known links. */
const PARSE_MS = 3_000;
/** How long to trust what is known before comparing it with the disk again. */
const RECHECK_MS = 30_000;
const LINE = 300;
const gone = (e: NodeJS.ErrnoException) => { if (e.code === "ENOENT" || e.code === "ENOTDIR") return null; throw e; };

/** Which note links to what, and which tags notes have, in one vault. Kept in memory and worked out again after a restart. */
export class LinkIndex {
  #root: string;
  #notes = new Map<string, Entry>();
  #names = new Names([]);
  #stale = true;
  #checked = 0;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(root: string) { this.#root = root; }

  /** Something in the vault changed. The work happens before the next question. */
  changed() { this.#stale = true; }

  /** Brings everything up to date. `now` looks at the disk even if nothing seems to have changed. */
  refresh(now = false): Promise<void> {
    const run = this.#tail.then(async () => {
      if (!now && !this.#stale && Date.now() - this.#checked < RECHECK_MS) return;
      this.#stale = false; // changes from here on are looked at next time
      try { await this.#scan(); } catch (error) { this.#stale = true; throw error; }
      this.#checked = Date.now();
    });
    this.#tail = run.catch(() => {});
    return run;
  }

  async #scan() {
    const files: string[] = [];
    const folders: string[] = [];
    const visit = async (folder: string) => {
      for (const entry of await readdir(join(this.#root, folder), { withFileTypes: true }).catch(gone) ?? []) {
        if (isHidden(entry.name)) continue;
        const path = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { folders.push(path); await visit(path); } else if (entry.isFile()) files.push(path);
      }
    };
    await visit("");
    const notes = files.filter(isNote);
    const known = new Map<string, Entry>();
    for (let i = 0; i < notes.length; i += BATCH) {
      const fresh: { path: string; stamp: string; revision: string; text: string }[] = [];
      await Promise.all(notes.slice(i, i + BATCH).map(async (path) => {
        const stat = await lstat(join(this.#root, path), { bigint: true }).catch(gone);
        if (!stat?.isFile()) return;
        const stamp = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join();
        const old = this.#notes.get(path);
        if (old?.stamp === stamp) { known.set(path, old); return; }
        known.set(path, { stamp, revision: "", links: null, tags: [] });
        if (stat.size > MAX_NOTE_BYTES) return;
        const bytes = await readFile(join(this.#root, path)).catch(gone);
        if (bytes) try { fresh.push({ path, stamp, revision: revisionOf(bytes), text: decodeNote(bytes).text }); } catch { /* not text */ }
      }));
      if (!fresh.length) continue;
      const found = await parseAll(fresh.map((f) => f.text));
      fresh.forEach(({ path, stamp, revision }, n) => known.set(path, { stamp, revision, links: found[n]?.links ?? null, tags: found[n]?.tags ?? [] }));
    }
    this.#notes = known;
    this.#names = new Names(files, folders);
  }

  async #read(path: string): Promise<{ bytes: Uint8Array; revision: string } | null> {
    const bytes = await readFile(join(this.#root, path)).catch(gone);
    return bytes && { bytes, revision: revisionOf(bytes) };
  }

  /** The lines on which some links are. Empty when the note changed a moment ago. */
  async #lines(path: string, links: NoteLink[]): Promise<LinkLine[]> {
    const read = await this.#read(path);
    if (!read || read.revision !== this.#notes.get(path)?.revision) return links.map(() => ({ line: 1, text: "" }));
    const { text } = decodeNote(read.bytes);
    const starts = [0, ...[...text.matchAll(/\r\n|\r|\n/g)].map((m) => m.index + m[0].length)];
    return links.map(({ at }) => {
      const line = starts.findLastIndex((s) => s <= at);
      const whole = /^[^\r\n]*/.exec(text.slice(starts[line], starts[line]! + 100_000))![0];
      const begin = Math.max(0, Math.min(at - starts[line]! - LINE / 3, whole.length - LINE));
      return { line: line + 1, text: `${begin ? "…" : ""}${whole.slice(begin, begin + LINE).trim()}${begin + LINE < whole.length ? "…" : ""}` };
    });
  }

  /** Where links written in a note lead. Null stands for nowhere. */
  async resolve(from: string, targets: string[]): Promise<Record<string, string | null>> {
    checkPath(from, "note");
    await this.refresh();
    return Object.fromEntries(targets.map((t) => [t, this.#names.wiki(t, from)]));
  }

  /** The notes that link to a file, in alphabetical order. */
  async backlinks(path: string, limit = 200, offset = 0): Promise<{ notes: Backlink[]; more: boolean }> {
    await this.refresh();
    const names = this.#names;
    const found: { path: string; links: NoteLink[] }[] = [];
    for (const [note, { links }] of this.#notes) {
      const here = note === path ? [] : links?.filter((l) => names.find(l, note) === path) ?? [];
      if (here.length) found.push({ path: note, links: here });
    }
    found.sort((a, b) => (a.path < b.path ? -1 : 1));
    const notes = await Promise.all(found.slice(offset, offset + limit).map(async ({ path, links }) => {
      const lines = await this.#lines(path, links.slice(0, 20));
      return { path, lines: lines.filter((l, i) => l.line !== lines[i - 1]?.line) };
    }));
    return { notes, more: found.length > offset + limit };
  }

  /** What a note links to, in the order of the note. Links is null when they could not be worked out. */
  async outgoing(path: string, limit = 200, offset = 0): Promise<{ links: Outgoing[] | null; more: boolean }> {
    await this.refresh();
    // Another program may have changed it since the last look at the disk.
    if ((await this.#read(path))?.revision !== this.#notes.get(path)?.revision) await this.refresh(true);
    const entry = this.#notes.get(path);
    if (!entry) throw new VaultError("NOT_FOUND", "There is no note at that path.");
    if (!entry.links) return { links: null, more: false };
    const found = new Map<string, { path: string | null; written: string; links: NoteLink[] }>();
    for (const link of entry.links) {
      const to = this.#names.find(link, path);
      const key = to === null ? `missing ${fold(link.path)}` : `file ${to}`;
      const same = found.get(key);
      if (same) same.links.push(link); else found.set(key, { path: to, written: link.path, links: [link] });
    }
    const page = [...found.values()].slice(offset, offset + limit).map((g) => ({ ...g, links: g.links.slice(0, 20) }));
    const lines = await this.#lines(path, page.flatMap((g) => g.links));
    let at = 0;
    return { links: page.map(({ links, ...about }) => {
      const here = lines.slice(at, at += links.length);
      return { ...about, lines: here.filter((l, i) => l.line !== here[i - 1]?.line) };
    }), more: found.size > offset + limit };
  }

  /** Links that lead to no file, and notes whose links could not be worked out. */
  async broken(limit = 500): Promise<{ links: BrokenLink[]; more: boolean; unread: string[] }> {
    await this.refresh();
    const names = this.#names;
    const links: BrokenLink[] = [];
    let more = false;
    for (const [path, entry] of [...this.#notes].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const here = entry.links?.filter((l) => names.find(l, path) === null) ?? [];
      const room = limit - links.length;
      if (here.length > room) more = true;
      if (!here.length || room <= 0) continue;
      const kept = here.slice(0, room);
      const lines = await this.#lines(path, kept);
      kept.forEach((l, i) => links.push({ path, kind: l.kind, target: l.path, ...lines[i]! }));
    }
    return { links, more, unread: [...this.#notes].filter(([, e]) => e.links === null).map(([p]) => p).slice(0, limit) };
  }

  /** Every tag in the vault with those above it, in alphabetical order. */
  async tags(): Promise<{ tags: TagInfo[]; unread: number }> {
    await this.refresh();
    const all = new Map<string, { notes: number; written: Map<string, number> }>();
    for (const { tags } of this.#notes.values()) {
      const here = new Set<string>(); // a note counts once for each tag
      for (const tag of tags) for (let end = tag.indexOf("/"); ; end = tag.indexOf("/", end + 1)) {
        const written = end < 0 ? tag : tag.slice(0, end);
        const key = tagKey(written);
        const entry = all.get(key) ?? { notes: 0, written: new Map() };
        entry.written.set(written, (entry.written.get(written) ?? 0) + 1);
        if (!here.has(key)) entry.notes++;
        here.add(key);
        all.set(key, entry);
        if (end < 0) break;
      }
    }
    const { compare } = new Intl.Collator("en", { numeric: true });
    // Compared part by part, so that a tag comes right before those below it.
    const order = (a: string, b: string) => { const [x, y] = [a.split("/"), b.split("/")]; for (let i = 0; i < x.length && i < y.length; i++) { const n = compare(x[i]!, y[i]!) || (x[i]! < y[i]! ? -1 : x[i]! > y[i]! ? 1 : 0); if (n) return n; } return x.length - y.length; };
    const names = new Map<string, string>(); // a tag's first part is written like the tag above it
    const tags = [...all].sort(([a], [b]) => order(a, b)).map(([key, { notes, written }]) => {
      const most = [...written].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
      const above = names.get(key.slice(0, Math.max(0, key.lastIndexOf("/"))));
      const tag = above === undefined ? most : `${above}/${most.slice(most.lastIndexOf("/") + 1)}`;
      names.set(key, tag);
      return { tag, notes };
    });
    return { tags,
      unread: [...this.#notes.values()].filter((e) => e.links === null).length };
  }

  /** The notes that have a tag or one below it, in alphabetical order. */
  async tagged(tag: string): Promise<string[]> {
    const wanted = tagKey(tag);
    await this.refresh();
    if (!wanted) return [];
    const { compare } = new Intl.Collator("en", { numeric: true });
    return [...this.#notes].filter(([, { tags }]) => tags.some((t) => { const key = tagKey(t); return key === wanted || key.startsWith(`${wanted}/`); })).map(([path]) => path).sort(compare);
  }

  /** Files whose name or path holds every typed word, best matches first. Notes come before other files. */
  async suggest(from: string, query: string, limit = 30): Promise<Suggestion[]> {
    checkPath(from, "note");
    await this.refresh();
    const names = this.#names;
    const words = fold(query).split(/[\s/]+/).filter(Boolean);
    const all = fold(query).trim();
    const own = from.slice(0, from.lastIndexOf("/") + 1);
    const scored = [];
    for (const path of names.files) {
      const folded = fold(path).replace(/\.md$/, "");
      const name = folded.slice(folded.lastIndexOf("/") + 1);
      if (path === from || !words.every((w) => folded.includes(w))) continue;
      const fit = name === all ? 0 : name.startsWith(all) ? 1 : name.includes(all) ? 2 : words.every((w) => name.includes(w)) ? 3 : 4;
      scored.push({ path, score: [fit, Number(!isNote(path)), Number(!(own && path.startsWith(own))), path.length] });
    }
    scored.sort((a, b) => { const n = a.score.findIndex((s, i) => s !== b.score[i]); return n < 0 ? (a.path < b.path ? -1 : 1) : a.score[n]! - b.score[n]!; });
    return scored.slice(0, limit).flatMap(({ path }) => { const text = names.textFor(path, from); return text === null ? [] : [{ path, text }]; });
  }

  /** Notes with links that lead somewhere now, and would lead nowhere or elsewhere after a move, or a deletion when `to` is null. */
  async affected(path: string, to: string | null): Promise<string[]> {
    await this.refresh();
    return this.#affected(path, to).map((a) => a.note).sort();
  }

  #affected(path: string, to: string | null) {
    const [before, after] = [this.#names, this.#names.after(path, to)];
    const found: { note: string; moved: string; links: { link: NoteLink; leads: string | null }[] }[] = [];
    for (const [note, { links }] of this.#notes) {
      const moved = movedPath(note, path, to);
      if (moved === null) continue;
      const wrong = (links ?? []).flatMap((link) => {
        const now = before.find(link, note);
        if (now === null) return [];
        const leads = movedPath(now, path, to);
        return after.find(link, moved) === leads && leads !== null ? [] : [{ link, leads }];
      });
      if (wrong.length) found.push({ note, moved, links: wrong });
    }
    return Object.assign(found, { after });
  }

  /**
   * Works out new text for every note whose links a move would change, so that each link keeps leading to the same file.
   * That includes the moved notes' own links, and links that a new name would otherwise capture. Changes nothing.
   */
  async plan(path: string, to: string): Promise<Plan> {
    await this.refresh(true);
    const affected = this.#affected(path, to);
    const plan: Plan = { rewrites: [], left: [] };
    for (const { note, moved, links } of affected) {
      const read = await this.#read(note);
      if (!read || read.revision !== this.#notes.get(note)!.revision) { plan.left.push(note); continue; }
      const { bom, text } = decodeNote(read.bytes);
      let out = "";
      let at = 0;
      let all = true;
      for (const { link, leads } of links) {
        const next = affected.after.rewrite(link, moved, leads!);
        if (next === null) { all = false; continue; }
        out += text.slice(at, link.from) + next;
        at = link.to;
      }
      if (!all) plan.left.push(note);
      const next = new TextEncoder().encode((bom ? "\uFEFF" : "") + out + text.slice(at));
      if (next.length > MAX_NOTE_BYTES) { if (all) plan.left.push(note); continue; }
      if (at) plan.rewrites.push({ path: note, revision: read.revision, bytes: read.bytes, next });
    }
    return plan;
  }
}

/** Reads the links and tags of many notes. When a batch takes too long, each of its notes gets its own chance. */
async function parseAll(texts: string[]): Promise<(Connections | null)[]> {
  try { return await linksBounded(texts, PARSE_MS); } catch (error) {
    if (!(error instanceof VaultError && error.code === "LIMIT_EXCEEDED")) throw error;
    if (texts.length === 1) return [null];
    const found: (Connections | null)[] = [];
    for (const text of texts) found.push(...await parseAll([text]));
    return found;
  }
}
