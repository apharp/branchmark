import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { readWiki, wikiText, type Wiki } from "../shared/wiki.ts";
import { api, messageOf, query } from "./api.ts";
import { isAttachment } from "./files.ts";
import { fileUrl, noteUrl, title } from "./paths.ts";
import { IconButton, Link, count } from "./ui.tsx";

/** Where the wiki links of a vault lead. The server knows; answers are kept, asked for in batches, and checked again when files change. */
export class LinkBook {
  #vault: string;
  /** By note, then by what the link says. */
  #known = new Map<string, Map<string, { to: string | null | undefined; old: boolean }>>();
  #wanted = new Map<string, Set<string>>();
  #listeners = new Set<() => void>();
  #version = 0;
  #timer = 0;
  constructor(vault: string) { this.#vault = vault; }

  subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  version = () => this.#version;
  #notify() { this.#version++; for (const listener of this.#listeners) listener(); }

  /** The file a link leads to, null for none, or undefined while that is not known yet. */
  look(from: string, target: string): string | null | undefined {
    if (!target) return from;
    const known = this.#known.get(from)?.get(target);
    if (!known || known.old) {
      if (known) known.old = false; else { if (!this.#known.has(from)) this.#known.set(from, new Map()); this.#known.get(from)!.set(target, { to: undefined, old: false }); }
      if (!this.#wanted.has(from)) this.#wanted.set(from, new Set());
      this.#wanted.get(from)!.add(target);
      this.#timer ||= window.setTimeout(() => void this.#ask(), 20);
    }
    return known?.to;
  }

  async #ask() {
    this.#timer = 0;
    const wanted = this.#wanted;
    this.#wanted = new Map();
    let news = false;
    for (const [from, targets] of wanted) for (let all = [...targets]; all.length; all = all.slice(500)) {
      const part = all.slice(0, 500);
      const paths = await this.#resolve(from, part).catch(() => null);
      for (const target of part) {
        const entry = this.#known.get(from)?.get(target);
        if (!entry) continue;
        if (!paths) { entry.old = true; continue; } // asked for again when it is next drawn
        if (entry.to !== paths[target]) { entry.to = paths[target] ?? null; news = true; }
      }
    }
    if (news) this.#notify();
  }

  #resolve = (from: string, targets: string[]) => api<{ paths: Record<string, string | null> }>("POST", `/vaults/${this.#vault}/links/resolve`, { from, targets }).then((r) => r.paths);

  /** The same, asking the server now unless a file is already known. */
  async find(from: string, target: string) { return this.look(from, target) ?? (await this.#resolve(from, [target]))[target] ?? null; }

  /** Files came, went or moved. */
  changed() {
    for (const targets of this.#known.values()) for (const entry of targets.values()) entry.old = true;
    this.#notify();
  }
}

let book: { vault: string; book: LinkBook } | null = null;
export const bookOf = (vault: string) => (book?.vault === vault ? book : book = { vault, book: new LinkBook(vault) }).book;

/** The address of what a wiki link leads to, or null when it cannot be opened here. */
export function wikiAddress(vault: string, path: string, { heading }: Wiki): { kind: "note" | "file"; url: string } | null {
  if (/\.md$/i.test(path)) return { kind: "note", url: noteUrl(vault, path) + (heading && `#${encodeURIComponent(heading)}`) };
  return isAttachment(path) ? { kind: "file", url: fileUrl(vault, path) } : null;
}
export const NO_NOTE = "There is no such note yet";

/** Where a link leads, kept up to date. */
export function useLink(vault: string, from: string, target: string) {
  const all = bookOf(vault);
  useSyncExternalStore(all.subscribe, all.version);
  return all.look(from, target);
}

/** A drawn `[[link]]`. */
export function WikiLink({ vault, path, inner, onHash, onMissing }: { vault: string; path: string; inner: string; onHash: (hash: string) => void; /** A link to a note that is not there was used. */ onMissing: (inner: string) => void }) {
  const wiki = readWiki(inner);
  const found = useLink(vault, path, wiki.target);
  const text = wikiText(wiki);
  if (found === undefined) return <span>{text}</span>;
  if (found === null) return <button type="button" className="missing" title={NO_NOTE} onClick={() => onMissing(inner)}>{text}</button>;
  const to = wikiAddress(vault, found, wiki);
  if (!to) return <span className="dead" title="This cannot be opened from here">{text}</span>;
  if (to.kind === "file") return <a href={to.url} target="_blank" rel="noopener noreferrer">{text}</a>;
  return <Link href={to.url} onClick={() => { if (found === path) onHash(encodeURIComponent(wiki.heading)); }}>{text}</Link>;
}

interface Lines { path: string; lines: { line: number; text: string }[] }
/** The notes that link to the open one. */
export function Backlinks({ vault, path, tick, close }: { vault: string; path: string; tick: number; close: () => void }) {
  const [found, setFound] = useState<{ notes: Lines[]; more: boolean } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    api<{ notes: Lines[]; more: boolean }>("GET", `/vaults/${vault}/links/back${query({ path })}`).then((r) => { if (!stale) { setFound(r); setError(""); } }, (e) => { if (!stale) setError(messageOf(e)); });
    return () => { stale = true; };
  }, [vault, path, tick]);
  return (
    <aside className="aside" aria-label="Links to this note">
      <header><h2>Links to this note</h2><IconButton icon="close" label="Close links" onClick={close} /></header>
      {error && <p className="error pad">{error}</p>}
      {found && !found.notes.length && <p className="muted pad">No other note links here yet. Type <code>[[</code> in a note to link to this one.</p>}
      <div className="backlinks">{found?.notes.map((n) => (
        <Link key={n.path} href={noteUrl(vault, n.path)} title={n.path}><strong>{title(n.path)}</strong>{n.lines.map((l) => <span key={l.line}>{l.text}</span>)}</Link>
      ))}</div>
      {found?.more && <p className="muted pad">Only the first {found.notes.length} notes are listed.</p>}
    </aside>
  );
}

interface Broken extends Record<"path" | "target" | "text", string> { line: number }
/** The links of a whole vault that lead nowhere. */
export function BrokenLinks({ vault, tick, page }: { vault: string; tick: number; page: (title: string, intro: string, children: ReactNode) => ReactNode }) {
  const [found, setFound] = useState<{ links: Broken[]; more: boolean; unread: string[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    api<{ links: Broken[]; more: boolean; unread: string[] }>("GET", `/vaults/${vault}/links/broken`).then((r) => { if (!stale) { setFound(r); setError(""); } }, (e) => { if (!stale) setError(messageOf(e)); });
    return () => { stale = true; };
  }, [vault, tick]);
  const notes = Map.groupBy(found?.links ?? [], (l) => l.path);
  return page("Broken links", "Links in your notes to notes, pictures and files that are not in this vault. Links to websites are not checked.", <>
    {error && <p className="error" role="alert">{error}</p>}
    {!found && !error && <p className="muted" role="status">Looking…</p>}
    {found && !found.links.length && <div className="empty"><strong>No broken links</strong><span>Every link in this vault leads somewhere.</span></div>}
    {found && found.links.length > 0 && <p className="muted">{found.more ? `The first ${found.links.length} are listed.` : `${count(found.links.length, "broken link")} in ${count(notes.size, "note")}.`}</p>}
    {[...notes].map(([path, links]) => (
      <section key={path} className="group"><h2><Link href={noteUrl(vault, path)}>{path.replace(/\.md$/i, "")}</Link></h2>
        <ul className="lines">{links.map((l, i) => <li key={i}><div><strong>{l.target}</strong><small>Line {l.line}: {l.text}</small></div></li>)}</ul>
      </section>
    ))}
    {found && found.unread.length > 0 && <details className="notice"><summary>{count(found.unread.length, "note")} could not be checked.</summary>These are too large, take too long to read, or are not plain text.<ul>{found.unread.map((p) => <li key={p}>{p}</li>)}</ul></details>}
  </>);
}
