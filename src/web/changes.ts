import type { RecentEntry, RecentFile } from "./api.ts";

/** Saves of one note closer together than this are shown as one. */
export const GAP_MS = 30 * 60_000;

/** What a person sees as one change: a move with its link updates, or several saves of one note. */
export interface Change { newest: RecentEntry; oldest: RecentEntry; saves: number; /** Notes whose links a move updated. */ links: RecentFile[] }

export function changesOf(entries: RecentEntry[]): Change[] {
  const changes: Change[] = [];
  const editing = new Map<string, Change>(); // the change that an older save of the same note may join
  let links: RecentEntry | null = null;
  for (const entry of entries) {
    const only = entry.files.length === 1 && !entry.others ? entry.files[0]! : null;
    if (entry.operation === "links") { if (links) changes.push(alone(links)); links = entry; continue; }
    const mine = links && entry.operation === "moved" && links.request === entry.request ? links.files : null;
    if (links && !mine) { changes.push(alone(links)); editing.clear(); }
    links = null;
    if (entry.operation !== "edited" || !only || entry.source === "external") { editing.clear(); changes.push({ ...alone(entry), links: mine ?? [] }); continue; }
    const last = editing.get(only.path);
    if (last && last.oldest.source === entry.source && last.oldest.author === entry.author && Date.parse(last.oldest.time) - Date.parse(entry.time) < GAP_MS) { last.oldest = entry; last.saves++; continue; }
    const change = alone(entry);
    editing.set(only.path, change);
    changes.push(change);
  }
  if (links) changes.push(alone(links));
  return changes;
}
const alone = (entry: RecentEntry): Change => ({ newest: entry, oldest: entry, saves: 1, links: [] });
