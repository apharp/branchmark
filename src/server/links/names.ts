import { posix } from "node:path";
import { fold, isNote } from "../vault/paths.ts";
import { relativeLink } from "./write.ts";
import type { NoteLink } from "./parse.ts";

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The files of a vault by name, and where links lead among them. */
export class Names {
  readonly files: ReadonlySet<string>;
  readonly folders = new Set<string>();
  /** Paths by file name, ignoring capitals. Shortest first, then in alphabetical order. */
  #byName = new Map<string, { path: string; folded: string }[]>();

  constructor(files: Iterable<string>, folders: Iterable<string> = []) {
    this.files = new Set(files);
    for (const folder of folders) this.folders.add(folder);
    for (const path of this.files) {
      const folded = fold(path);
      const name = baseOf(folded);
      const same = this.#byName.get(name);
      if (same) same.push({ path, folded }); else this.#byName.set(name, [{ path, folded }]);
      for (let dir = posix.dirname(path); dir !== "." && !this.folders.has(dir); dir = posix.dirname(dir)) this.folders.add(dir);
    }
    for (const same of this.#byName.values()) if (same.length > 1) same.sort((a, b) => a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  }

  /** The same vault after an item moved, or went away when `to` is null. */
  after(path: string, to: string | null): Names {
    const all = (list: Iterable<string>) => [...list].map((p) => movedPath(p, path, to)).filter((p) => p !== null);
    return new Names(all(this.files), all(this.folders));
  }

  /** The file or folder a link in the note `from` leads to, or null. */
  find(link: Pick<NoteLink, "kind" | "path">, from: string): string | null {
    if (link.kind !== "markdown") return this.wiki(link.path, from);
    const path = posix.normalize(posix.join(posix.dirname(from), link.path)).replace(/\/$/, "");
    return this.files.has(path) || this.folders.has(path) ? path : null;
  }

  /**
   * Where `[[target]]` leads, by Obsidian's rules. In this order: the exact path from the top of the vault, then notes whose path ends
   * like that, with those below the linking note's own folder first and the shortest path first. "./" and "../" start at the note, and "/" at the top.
   */
  wiki(target: string, from: string): string | null {
    if (!target) return from;
    let wanted = fold(target);
    const own = fold(parentOf(from));
    const exact = /^(\/|\.\.?\/)/.test(wanted) && (own !== "" || !wanted.startsWith("./")); // at the top, "./" means nothing
    if (wanted.startsWith("/")) wanted = wanted.slice(1);
    else if (/^\.\.?\//.test(wanted)) wanted = posix.normalize(`/${own}${wanted}`).slice(1); // never leads above the top
    for (const key of [wanted, `${wanted}.md`]) {
      const same = this.#byName.get(baseOf(key));
      if (!same || !baseOf(key)) continue;
      const whole = same.filter((f) => f.folded === key);
      if (whole.length) return (whole.find((f) => f.path === target || f.path === `${target}.md`) ?? whole[0]!).path;
      if (exact) continue;
      const ending = same.filter((f) => f.folded.endsWith(key)); // "o/Note" finds "Foo/Note" in Obsidian too;
      const found = ending.find((f) => own && f.folded.startsWith(own)) ?? ending[0];
      if (found) return found.path;
    }
    return null;
  }

  /** What to write between the brackets to reach a file: its name when no other file has it, or else its path. Null when no link can. */
  textFor(path: string, from: string, { whole = false, ending = false } = {}): string | null {
    const short = ending || !isNote(path) ? path : path.slice(0, -3);
    const alone = this.#byName.get(baseOf(fold(path)))?.length === 1;
    return [...(alone && !whole ? [baseOf(short)] : []), short, path].find((text) => writable(text) && this.wiki(text, from) === path) ?? null;
  }

  /** What a link must say after its note or its file moved, or null when nothing can be written there that leads to the file. */
  rewrite(link: NoteLink, from: string, path: string): string | null {
    if (link.kind === "markdown") {
      const text = relativeLink(from, path);
      return `${link.path.startsWith("./") && !text.startsWith("../") ? "./" : ""}${text}${link.path.endsWith("/") ? "/" : ""}`;
    }
    // Relative links become ordinary ones, as in Obsidian. Whoever wrote a path or ".md" keeps it.
    const text = this.textFor(path, from, { whole: link.path.includes("/") && !/^\.\.?\//.test(link.path), ending: isNote(link.path) });
    return text !== null && link.kind === "property" && /["'\\]/.test(text) ? null : text;
  }
}

const writable = (text: string) => !/[#|\r\n]|\[\[|\]\]|^\s|\s$|^\[|[\]\\]$/.test(text);

/** Where a path is after an item moved, or null when it went away with it. */
export const movedPath = (path: string, from: string, to: string | null) =>
  path !== from && !path.startsWith(`${from}/`) ? path : to === null ? null : to + path.slice(from.length);
