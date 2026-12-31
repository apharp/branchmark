import { useEffect, useMemo, useState } from "react";
import { ApiError, api, messageOf, query, type HistoryEntry, type Version } from "./api.ts";
import { GAP_MS } from "./changes.ts";
import type { NoteSession } from "./session.ts";
import { Dialog, Diff, Form, IconButton, ago } from "./ui.tsx";

/** Saves close together by the same person or app, shown as one. Newest first. */
interface Group { newest: HistoryEntry; oldest: HistoryEntry; saves: number }

export function grouped(entries: HistoryEntry[]): Group[] {
  const groups: Group[] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    const joins = last && entry.action === "edited" && last.oldest.action === "edited" && entry.source === last.oldest.source && entry.author === last.oldest.author &&
      entry.source !== "external" && Date.parse(last.oldest.time) - Date.parse(entry.time) < GAP_MS;
    if (joins) { last.oldest = entry; last.saves++; } else groups.push({ newest: entry, oldest: entry, saves: 1 });
  }
  return groups;
}

export const who = (e: Pick<HistoryEntry, "source" | "userId" | "author">, userId: string) =>
  e.source === "outside" ? "Another program" : e.source === "system" ? "Branchmark" : e.source === "web" && e.userId === userId ? "You" : e.author;
function what({ newest, oldest, saves }: Group) {
  switch (newest.action) {
    case "created": return "Created";
    case "moved": return `Moved from ${oldest.previous?.path ?? "elsewhere"}${newest.guessed ? " (a guess)" : ""}`;
    case "deleted": return "Deleted";
    case "restored": return "Restored an older version";
    case "links": return "Links updated after a move";
    default: return saves > 1 ? `Edited, ${saves} saves` : "Edited";
  }
}
const versionOf = ({ newest }: Group): Version | null => (newest.action === "deleted" ? newest.previous : { commit: newest.commit, path: newest.path });
const key = (g: Group) => g.oldest.commit;

export function History({ vault, userId, session, tick, canEdit, close, say }: {
  vault: string; userId: string; session: NoteSession; /** Changes whenever the note's history may have. */ tick: number; canEdit: boolean; close: () => void; say: (text: string) => void;
}) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [limit, setLimit] = useState(100);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState("");
  const [toNow, setToNow] = useState(false);
  const [patch, setPatch] = useState<{ patch: string; binary: boolean } | null>(null);
  const [viewing, setViewing] = useState<{ version: Version; time: string; content: string } | null>(null);
  const groups = useMemo(() => grouped(entries ?? []), [entries]);
  const group = groups.find((g) => key(g) === picked) ?? groups[0];

  useEffect(() => {
    let stale = false;
    api<{ entries: HistoryEntry[]; more: boolean }>("GET", `/vaults/${vault}/history${query({ path: session.path, limit })}`)
      .then((r) => { if (!stale) { setEntries(r.entries); setMore(r.more); setError(""); } }, (e) => { if (!stale) setError(messageOf(e)); });
    return () => { stale = true; };
  }, [vault, session.path, tick, limit]);

  const version = group && versionOf(group);
  useEffect(() => {
    if (!group) return;
    let stale = false;
    const body = toNow ? { older: version, newer: { current: session.path } } : { older: group.oldest.previous, newer: group.newest.action === "deleted" ? null : version };
    api<{ patch: string; binary: boolean }>("POST", `/vaults/${vault}/history/compare`, body).then((p) => { if (!stale) setPatch(p); }, (e) => { if (!stale) setError(messageOf(e)); });
    return () => { stale = true; };
  }, [vault, session.path, group?.newest.commit, group?.oldest.commit, toNow, toNow && tick]);

  return (
    <aside className="aside" aria-label="History">
      <header><h2>History</h2><IconButton icon="close" label="Close history" onClick={close} /></header>
      {error && <p className="error">{error}</p>}
      {entries && !entries.length && <p className="muted pad">Nothing is recorded for this note yet.</p>}
      <div className="commits">
        {groups.map((g) => (
          <button key={key(g)} type="button" aria-pressed={g === group} className={g === group ? "on" : ""} onClick={() => setPicked(key(g))}>
            <span><span className={`who ${g.newest.source === "mcp" ? "ai" : ""}`}>{who(g.newest, userId)}</span> <time dateTime={g.newest.time} title={new Date(g.newest.time).toLocaleString()}>{ago(g.newest.time)}</time></span>
            <span>{what(g)}</span>
          </button>
        ))}
        {more && <button type="button" onClick={() => setLimit(500)} disabled={limit === 500}>{limit === 500 ? "Older changes are in the vault’s Git history" : "Show older changes"}</button>}
      </div>
      {group && (
        <section className="changes" aria-label="What changed">
          <div className="segments" role="group" aria-label="Compare">
            <button type="button" aria-pressed={!toNow} onClick={() => setToNow(false)}>This change</button>
            <button type="button" aria-pressed={toNow} onClick={() => setToNow(true)}>Since then</button>
          </div>
          {patch && (patch.binary ? <p className="muted">This version is not plain text.</p> : <Diff patch={patch.patch} />)}
          {version && <button type="button" className="button" onClick={async () => {
            try { setViewing({ version, time: group.newest.time, ...await api<{ content: string }>("GET", `/vaults/${vault}/history/version${query({ ...version })}`) }); } catch (e) { setError(messageOf(e)); }
          }}>Look at this version</button>}
          <p className="muted small">Commit <code>{group.newest.commit.slice(0, 7)}</code></p>
        </section>
      )}
      {viewing && (
        <Dialog title={`Version from ${ago(viewing.time).toLowerCase()}`} onClose={() => setViewing(null)} wide>
          <pre className="version" tabIndex={0}>{viewing.content || "(empty)"}</pre>
          {canEdit && <Form submit="Restore this version" cancel={() => setViewing(null)} action={async () => {
            if (!(await session.save())) throw new ApiError("UNSAVED", "Your latest edits are not saved yet. Settle that first.");
            const { changed } = await api<{ changed: boolean }>("POST", `/vaults/${vault}/history/restore`, { path: session.path, expected: session.revision, version: viewing.version });
            await session.check();
            setViewing(null); setPicked("");
            say(changed ? "Restored. The newer text is still in the history." : "The note already has this text.");
          }}><p className="muted">This saves the older text as a new change. Nothing is erased.</p></Form>}
        </Dialog>
      )}
    </aside>
  );
}
