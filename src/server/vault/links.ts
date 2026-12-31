import { readFile, readdir, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { isHidden, isNote } from "./paths.ts";
import { MAX_NOTE_BYTES } from "./vault.ts";

/** Destinations of Markdown links, images and reference definitions. Good enough for a warning. */
const DESTINATION = /\](?:\(|:)[ \t]*(?:<([^<>\n]+)>|([^\s)]+))/g;

function target(from: string, destination: string): string | null {
  if (/^([a-z][a-z0-9+.-]*:|[/#?])/i.test(destination)) return null;
  let path = destination.replace(/[?#].*$/, "");
  try { path = decodeURIComponent(path); } catch { /* keep it as written */ }
  return posix.normalize(posix.join(posix.dirname(from), path)).replace(/\/$/, "");
}

/** Works out which notes hold a link that works now and would not after the move. Changes nothing. */
export async function linksBrokenBy(root: string, path: string, to: string | null): Promise<string[]> {
  const items = new Set<string>();
  const notes: string[] = [];
  const visit = async (folder: string) => {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      if (isHidden(entry.name)) continue;
      const at = folder ? `${folder}/${entry.name}` : entry.name;
      items.add(at);
      if (entry.isDirectory()) await visit(at);
      else if (entry.isFile() && isNote(at)) notes.push(at);
    }
  };
  await visit("");
  const inside = (p: string) => p === path || p.startsWith(`${path}/`);
  const moved = (p: string) => (!inside(p) ? p : to === null ? null : to + p.slice(path.length));
  const broken: string[] = [];
  for (let i = 0; i < notes.length; i += 64) {
    const found = await Promise.all(notes.slice(i, i + 64).map(async (note) => {
      const after = moved(note);
      if (after === null || (await stat(join(root, note))).size > MAX_NOTE_BYTES) return false;
      const text = await readFile(join(root, note), "utf8");
      return [...text.matchAll(DESTINATION)].some(([, angled, bare]) => {
        const now = target(note, (angled ?? bare)!);
        return now !== null && items.has(now) && target(after, (angled ?? bare)!) !== moved(now);
      });
    }));
    broken.push(...notes.slice(i, i + 64).filter((_, n) => found[n]));
  }
  return broken;
}
