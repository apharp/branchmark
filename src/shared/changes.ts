/** What joining needs to know of one save. */
interface Save { commit: string; time: string; author: string; source: string; /** Why it was made, if anyone said. */ reason: string | null }
interface Entry<F> extends Save { operation: string; request: string | null; files: F[]; others: number }

/** Saves of one note closer together than this are shown as one. */
const GAP_MS = 30 * 60_000;

/** What a person sees as one change: a move with its link updates, or several saves of one note. */
export interface Change<E extends Entry<unknown>> { newest: E; oldest: E; saves: number; /** Notes whose links a move updated. */ links: E["files"] }

/** Whether an older save belongs with a newer one. A save that says why it was made stands alone, so that its reason is not lost. */
const joins = (newer: Save, older: Save) => newer.source === older.source && newer.author === older.author && older.source !== "external" && newer.reason === null && older.reason === null &&
  Date.parse(newer.time) - Date.parse(older.time) < GAP_MS;

export function changesOf<E extends Entry<{ path: string }>>(entries: E[]): Change<E>[] {
  const changes: Change<E>[] = [];
  const editing = new Map<string, Change<E>>(); // the change that an older save of the same note may join
  let links: E | null = null;
  for (const entry of entries) {
    const only = entry.files.length === 1 && !entry.others ? entry.files[0]! : null;
    if (entry.operation === "links") { if (links) changes.push(alone(links)); links = entry; continue; }
    const mine = links && entry.operation === "moved" && links.request === entry.request ? links.files : null;
    if (links && !mine) { changes.push(alone(links)); editing.clear(); }
    links = null;
    if (entry.operation !== "edited" || !only || entry.source === "external") { editing.clear(); changes.push({ ...alone(entry), links: mine ?? [] }); continue; }
    const last = editing.get(only.path);
    if (last && joins(last.oldest, entry)) { last.oldest = entry; last.saves++; continue; }
    const change = alone(entry);
    editing.set(only.path, change);
    changes.push(change);
  }
  if (links) changes.push(alone(links));
  return changes;
}
const alone = <E extends Entry<unknown>>(entry: E): Change<E> => ({ newest: entry, oldest: entry, saves: 1, links: [] });

/** Saves of one note close together by the same person or app, shown as one. Newest first. */
export interface Group<E> { newest: E; oldest: E; saves: number }

export function grouped<E extends Save & { action: string }>(entries: E[]): Group<E>[] {
  const groups: Group<E>[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (last && entry.action === "edited" && last.oldest.action === "edited" && joins(last.oldest, entry)) { last.oldest = entry; last.saves++; }
    else groups.push({ newest: entry, oldest: entry, saves: 1 });
  }
  return groups;
}
