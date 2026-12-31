import { ChangeSet, Text } from "@codemirror/state";
import { Chunk, diff } from "@codemirror/merge";
import { ApiError, api, messageOf, query, type Saving } from "./api.ts";

export type Status = "loading" | "saved" | "editing" | "saving" | "waiting" | "offline" | "conflict" | "gone" | "failed";
interface Loaded { revision: string; content: string }
interface Draft { revision: string; changes: unknown; text: string }

/** Every save is a commit, so saving waits for a pause in typing, but never longer than the limit. */
const PAUSE_MS = 60_000;
const LIMIT_MS = 10 * 60_000;
/** For text left over from last time. */
const SOON_MS = 3_000;
const RETRY_MS = 5_000;
/** Splits like CodeMirror and the server do, so positions agree whatever the line endings are. */
const toText = (content: string) => Text.of(content.split(/\r\n?|\n/));

/** The change that turns one text into another, touching only what differs. */
export function changeBetween(a: Text, b: Text): ChangeSet {
  const text = b.toString();
  return ChangeSet.of(diff(a.toString(), text, { scanLimit: 2_000 }).map((c) => ({ from: c.fromA, to: c.toA, insert: b.slice(c.fromB, c.toB) })), a.length);
}

const PREFIX = "branchmark:draft:";
/** Differing lines of two texts, written like a patch: `-` for the first and `+` for the second. */
export function lineDiff(a: Text, b: Text): string {
  const lines = (doc: Text, mark: string, from: number, to: number) => (to > from ? doc.sliceString(from, Math.min(to, doc.length)).replace(/\n$/, "").split("\n").map((l) => `${mark}${l}\n`).join("") : "");
  return Chunk.build(a, b, { scanLimit: 2_000 }).map((c) => `@@\n${lines(a, "-", c.fromA, c.toA)}${lines(b, "+", c.fromB, c.toB)}`).join("");
}

/** Tells the sidebar when a note gets or loses a draft. */
const draftsChanged = new EventTarget();
const announce = () => draftsChanged.dispatchEvent(new Event("changed"));
export function watchDrafts(listener: () => void) {
  draftsChanged.addEventListener("changed", listener); window.addEventListener("storage", listener); // the latter is other tabs
  return () => { draftsChanged.removeEventListener("changed", listener); window.removeEventListener("storage", listener); };
}
export const draftKeys = (userId: string) => Object.keys(localStorage).filter((key) => key.startsWith(`${PREFIX}${userId}:`));
/** Paths of the notes in a vault with text that only this browser has. */
export const draftPaths = (userId: string, vault: string) => draftKeys(userId).map((key) => key.slice(`${PREFIX}${userId}:`.length)).filter((k) => k.startsWith(`${vault}:`)).map((k) => k.slice(vault.length + 1));
/** Keeps drafts with their notes when an item moves. */
export function moveDrafts(userId: string, vault: string, from: string, to: string) {
  for (const path of draftPaths(userId, vault)) {
    if (path !== from && !path.startsWith(`${from}/`)) continue;
    const [old, next] = [`${PREFIX}${userId}:${vault}:${path}`, `${PREFIX}${userId}:${vault}:${to}${path.slice(from.length)}`];
    try { if (localStorage.getItem(next) === null) { localStorage.setItem(next, localStorage.getItem(old)!); localStorage.removeItem(old); } } catch { /* no room; it stays under the old name */ }
  }
  announce();
}

/**
 * One open note: its text, what is not saved yet, and saving it. Only the edits travel, never the whole note,
 * and nothing is ever replaced on the server unless it is the version these edits were made to.
 */
export class NoteSession {
  path: string;
  status: Status = "loading";
  /** Why the last save failed, or why the note cannot be shown. */
  message = "";
  /** False until the note's text has arrived. */
  loaded = false;
  doc = Text.empty;
  /** The server's version, when it changed under edits that are not saved. */
  theirs: { revision: string; doc: Text } | null = null;
  /** Shows a change from elsewhere in the editor. */
  onReplace: (changes: ChangeSet) => void = () => {};

  #url: string;
  #owner: string;
  #revision = "";
  /** Edits since the server's version. */
  #pending: ChangeSet | null = null;
  /** The text last sent, while it is not known whether it arrived. */
  #unsure: Text | null = null;
  #running: Promise<void> | null = null;
  #timer = 0;
  #draftTimer = 0;
  #drafted = false;
  #closed = false;
  /** When the oldest edit that is not saved was made. */
  #since = 0;
  #saving: () => Saving;
  #version = 0;
  #listeners = new Set<() => void>();

  constructor(vault: string, userId: string, path: string, saving: () => Saving) {
    this.#saving = saving;
    this.#url = `/vaults/${vault}/notes`;
    this.#owner = `${PREFIX}${userId}:${vault}:`;
    this.path = path;
  }

  subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  version = () => this.#version;
  get revision() { return this.#revision; }
  get unsaved() { return this.#pending !== null; }

  #set(status: Status, message = "") {
    this.status = status;
    this.message = message;
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  async load() {
    try {
      const found = await this.#fetch();
      this.#revision = found.revision;
      this.doc = toText(found.content);
      this.loaded = true;
      const draft = this.#readDraft();
      if (!draft) return this.#set("saved");
      this.#drafted = true;
      const mine = toText(draft.text);
      if (mine.eq(this.doc)) { this.#dropDraft(); return this.#set("saved"); }
      if (draft.revision === found.revision) {
        this.#pending = this.#restore(draft, mine);
        this.doc = mine;
        this.#set("editing");
        this.#autosave(SOON_MS);
      } else {
        this.theirs = { revision: found.revision, doc: this.doc };
        this.#pending = changeBetween(this.doc, mine);
        this.doc = mine;
        this.#set("conflict");
      }
    } catch (error) {
      const draft = error instanceof ApiError && error.code === "NOT_FOUND" ? this.#readDraft() : null;
      if (draft) { // the note went away, but its unsaved text is still here
        this.doc = toText(draft.text);
        this.#revision = draft.revision;
        this.#pending = changeBetween(Text.empty, this.doc);
        this.loaded = this.#drafted = true;
      }
      if (error instanceof ApiError && error.code === "NOT_FOUND") this.#set("gone");
      else this.#set("failed", messageOf(error));
    }
  }

  #restore(draft: Draft, mine: Text) {
    try {
      const changes = ChangeSet.fromJSON(draft.changes);
      if (changes.length === this.doc.length && changes.apply(this.doc).eq(mine)) return changes;
    } catch { /* work it out again */ }
    return changeBetween(this.doc, mine);
  }

  #fetch() { return api<Loaded>("GET", this.#url + query({ path: this.path })); }

  /** Takes in an edit made in the editor. */
  edit(changes: ChangeSet) {
    this.doc = changes.apply(this.doc);
    this.#pending = this.#pending ? this.#pending.compose(changes) : changes;
    this.#since ||= Date.now();
    if (!this.#draftTimer) this.#draftTimer = window.setTimeout(() => this.#writeDraft(), 300);
    if (this.status === "conflict" || this.status === "gone") return this.#set(this.status);
    this.#set(this.#running ? "saving" : "editing");
    this.#autosave();
  }

  #schedule(ms: number) {
    clearTimeout(this.#timer);
    if (!this.#closed) this.#timer = window.setTimeout(() => void this.save(false), ms);
  }

  /** Saves after a pause, or never when the person saves by hand. */
  #autosave(pause = PAUSE_MS) {
    clearTimeout(this.#timer);
    if (this.#saving() === "auto") this.#schedule(Math.min(pause, Math.max(0, this.#since + LIMIT_MS - Date.now())));
  }

  /** The person turned to something else. Saves, or keeps a draft when they save by hand. */
  async rest() { if (this.#saving() === "auto") await this.save(); else this.#writeDraft(); }

  /** Whether closing the page now could lose text, or leave some unsaved without the person expecting it. */
  leaving(): boolean {
    if (!this.#pending) return false;
    const kept = this.#writeDraft();
    return !kept || (this.#saving() === "auto" && !["editing", "saving"].includes(this.status));
  }

  /** Goes back to the saved version. */
  async discard() {
    while (this.#running) await this.#running;
    const found = await this.#fetch();
    this.#revision = found.revision;
    this.theirs = this.#pending = this.#unsure = null;
    this.#show(toText(found.content));
    this.#settle();
  }

  /** Saves what was typed. Resolves to whether all of it is on the server. Autosave leaves text typed meanwhile for next time. */
  async save(everything = true): Promise<boolean> {
    clearTimeout(this.#timer);
    while (this.#running) await this.#running;
    if (!this.#pending) return true;
    if (this.theirs || this.status === "gone") return false;
    this.#running = this.#send(this.#pending).finally(() => { this.#running = null; });
    await this.#running;
    if (everything && this.status === "editing") return this.save(); // typed while saving
    return !this.#pending;
  }

  async #send(sent: ChangeSet) {
    const doc = this.doc;
    this.#pending = null;
    this.#since = 0;
    this.#set("saving");
    try {
      const saved = await api<{ revision: string }>("PATCH", this.#url, { path: this.path, expected: this.#revision, changes: sent.toJSON() });
      this.#revision = saved.revision;
      this.#unsure = null;
      this.#settle();
    } catch (error) {
      const later = this.#pending as ChangeSet | null;
      this.#pending = later ? sent.compose(later) : sent;
      this.#writeDraft();
      const code = error instanceof ApiError ? error.code : "";
      if (code === "REVISION_CONFLICT") return this.#compare().catch(() => this.#retry("offline"));
      if (code === "NOT_FOUND") return this.#set("gone");
      if (code === "REPO_DIRTY") return this.#retry("waiting");
      if (["OFFLINE", "COMMIT_PENDING", "IO_ERROR", "LIMIT_EXCEEDED"].includes(code)) {
        this.#unsure = doc;
        return this.#retry(code === "OFFLINE" ? "offline" : "failed", messageOf(error));
      }
      this.#set("failed", messageOf(error));
    }
  }

  #retry(status: Status, message = "") { this.#set(status, message); this.#schedule(RETRY_MS); }

  /** After the server and this session agree on a revision. */
  #settle() {
    if (this.#pending) { this.#since ||= Date.now(); this.#writeDraft(); this.#set("editing"); this.#autosave(); }
    else { this.#dropDraft(); this.#set("saved"); }
  }

  /** Looks at the server's version, because something there may have changed. Does nothing if `revision` is already known here. */
  async check(revision?: string | null) {
    if (this.#closed || this.status === "loading") return;
    if (!this.loaded) return this.load(); // it was missing or unreadable before
    while (this.#running) await this.#running;
    if (this.#closed || (revision && revision === this.#revision && this.status !== "gone")) return;
    this.#running = this.#compare().catch((error) => {
      if (error instanceof ApiError && error.code === "NOT_FOUND") this.#set("gone");
      else if (!this.#pending && error instanceof ApiError && error.code !== "OFFLINE") this.#set("failed", error.message);
    }).finally(() => { this.#running = null; });
    await this.#running;
  }

  async #compare() {
    const found = await this.#fetch();
    const latest = toText(found.content);
    if (found.revision === this.#revision && !this.theirs) {
      if (this.status === "gone" || (this.status === "failed" && !this.#pending)) this.#settle();
      else if (this.status === "saving") this.#settle();
      return;
    }
    if (!this.#pending || latest.eq(this.doc) || (this.#unsure && latest.eq(this.#unsure))) {
      // Nothing of ours is at risk: no edits, the same edits, or edits that arrived although the reply was lost.
      const mine = this.#pending && !latest.eq(this.doc);
      this.#revision = found.revision;
      this.theirs = null;
      this.#unsure = null;
      if (mine) this.#pending = changeBetween(latest, this.doc);
      else { this.#pending = null; this.#show(latest); }
      return this.#settle();
    }
    this.theirs = { revision: found.revision, doc: latest };
    this.#writeDraft();
    this.#set("conflict");
  }

  #show(doc: Text) {
    if (doc.eq(this.doc)) return;
    const changes = changeBetween(this.doc, doc);
    this.doc = doc;
    this.onReplace(changes);
  }

  /** Saves this text over the server's version, which stays in the history. */
  async keepMine() {
    if (!this.theirs) return;
    this.#revision = this.theirs.revision;
    this.#pending = changeBetween(this.theirs.doc, this.doc);
    this.theirs = null;
    this.#set("editing");
    await this.save();
  }

  useTheirs() {
    if (!this.theirs) return;
    const { revision, doc } = this.theirs;
    this.#revision = revision;
    this.theirs = this.#pending = null;
    this.#show(doc);
    this.#settle();
  }

  /** Makes the note again after it was deleted elsewhere, with this text. */
  async createAgain() {
    try {
      const made = await api<{ revision: string }>("POST", this.#url, { path: this.path, content: this.doc.toString() });
      this.#revision = made.revision;
      this.theirs = this.#pending = null;
      this.#settle();
    } catch (error) { this.#set("gone", messageOf(error)); }
  }

  /** Follows the note to a new path. Unsaved text goes along. */
  moveTo(path: string) {
    this.#dropDraft();
    this.path = path;
    this.#writeDraft();
    this.#version++;
  }

  /** Saves what is left and stops. Text that is not saved stays in this browser until the note is opened again. False if that was not the person's choice. */
  async close(): Promise<boolean> {
    const kept = this.#writeDraft();
    this.#closed = true;
    this.onReplace = () => {};
    if (kept && this.#saving() === "manual") { clearTimeout(this.#timer); return true; }
    const saved = await this.save();
    clearTimeout(this.#timer);
    return saved;
  }

  #readDraft(): Draft | null {
    try { return JSON.parse(localStorage.getItem(this.#owner + this.path) ?? "null") as Draft | null; } catch { return null; }
  }
  /** Returns false when there was something to keep, but no room for it. */
  #writeDraft(): boolean {
    clearTimeout(this.#draftTimer);
    this.#draftTimer = 0;
    if (!this.#pending) return true;
    try {
      localStorage.setItem(this.#owner + this.path, JSON.stringify({ revision: this.#revision, changes: this.#pending.toJSON(), text: this.doc.toString() } satisfies Draft));
      if (!this.#drafted) { this.#drafted = true; announce(); }
      return true;
    } catch { return false; /* leaving the page still warns */ }
  }
  #dropDraft() {
    clearTimeout(this.#draftTimer);
    this.#draftTimer = 0;
    if (!this.#drafted) return;
    localStorage.removeItem(this.#owner + this.path);
    this.#drafted = false;
    announce();
  }
}
