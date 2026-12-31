import { useEffect, useMemo, useState } from "react";
import { api, messageOf, query, type RecentEntry, type RecentFile, type VaultInfo } from "./api.ts";
import { changesOf, type Change as Joined } from "../shared/changes.ts";
import { who } from "./history.tsx";
import { noteUrl } from "./paths.ts";
import { Page } from "./pages.tsx";
import { Diff, Link, ago, count } from "./ui.tsx";

type Change = Joined<RecentEntry>;

const short = (path: string) => path.replace(/\.md$/i, "");
const DONE = { added: "Created", edited: "Edited", deleted: "Deleted", moved: "Moved" };
function what({ newest: e, saves }: Change): string {
  const all = e.files.length + e.others;
  const [only] = e.files;
  switch (e.operation) {
    case "moved": return `Moved ${short(e.from ?? "")} to ${short(e.to ?? "")}`;
    case "deleted": return `Moved ${short(e.from ?? "")} to the trash`;
    case "restored": return e.to !== null ? `Brought back ${short(e.to)}` : `Went back to an older text of ${short(only!.path)}`;
    case "links": return `Updated links in ${count(all, "note")}`;
    case "imported": return `Added ${count(all, "file")} that ${all === 1 ? "was" : "were"} already in the folder`;
    default: return all > 1 ? `Changed ${count(all, "file")}` : only!.change === "moved" ? `Moved ${short(only!.from!)} to ${short(only!.path)}` : `${DONE[only!.change]} ${short(only!.path)}${saves > 1 ? `, ${saves} saves` : ""}`;
  }
}
/** Whether the change can be undone as a whole, and how the server is told. */
function undoOf({ newest: e, oldest }: Change): object | null {
  if (e.operation === "moved" || e.operation === "deleted" || (e.operation === "restored" && e.to !== null)) return e.from !== null || e.to !== null ? { commit: e.commit } : null;
  return e.operation !== "imported" && e.files.length + e.others === 1 && e.previous ? { commit: e.commit, first: oldest.commit, path: e.files[0]!.path } : null;
}

function FileDiff({ vault, file, newest, oldest }: { vault: string; file: RecentFile; newest: RecentEntry; oldest: RecentEntry }) {
  const [patch, setPatch] = useState<{ patch: string; binary: boolean } | null>(null);
  const [error, setError] = useState("");
  const isNote = /\.md$/i.test(file.path);
  useEffect(() => {
    if (!isNote) return;
    const older = file.change === "added" || !oldest.previous ? null : { commit: oldest.previous, path: file.from ?? file.path };
    api<{ patch: string; binary: boolean }>("POST", `/vaults/${vault}/history/compare`, { older, newer: file.change === "deleted" ? null : { commit: newest.commit, path: file.path } }).then(setPatch, (e) => setError(messageOf(e)));
  }, []);
  if (error) return <p className="error">{error}</p>;
  if (!isNote || patch?.binary) return <p className="muted">This file is not plain text.</p>;
  return patch && <Diff patch={patch.patch} />;
}

function Row({ vault, userId, change, canEdit, done }: { vault: string; userId: string; change: Change; canEdit: boolean; done: (text: string) => void }) {
  const [open, setOpen] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { newest: e, oldest, links } = change;
  const whole = undoOf(change);
  const single = e.files.length + e.others === 1 ? e.files[0]! : null;
  const list = single && !links.length ? [] : [...(e.operation === "moved" ? [] : e.files), ...links];
  const undo = async (request: object) => {
    setBusy(true); setError("");
    try {
      const { path } = await api<{ path: string | null }>("POST", `/vaults/${vault}/recent/undo`, request);
      done(path === null ? "Undone. It is in the trash." : "Undone.");
    } catch (x) { setError(messageOf(x)); } finally { setBusy(false); }
  };
  const here = single && single.change !== "deleted" && /\.md$/i.test(single.path) ? single.path : null;
  return (
    <li className="change">
      <div><strong>{what(change)}</strong>
        <small><span className={`who ${e.source === "mcp" ? "ai" : ""}`}>{who(e, userId)}</span> <time dateTime={e.time} title={new Date(e.time).toLocaleString()}>{ago(e.time)}</time>{links.length > 0 && `. Links updated in ${count(links.length, "note")}`}</small></div>
      <div className="buttons">
        {here && <Link className="button small" href={noteUrl(vault, here)}>Open</Link>}
        {((single && single.change !== "moved") || list.length > 0) && <button type="button" className="button small" aria-expanded={open !== ""} onClick={() => setOpen(open ? "" : "all")}>{open ? "Hide" : "Show"}</button>}
        {canEdit && whole && <button type="button" className="button small" disabled={busy} onClick={() => void undo(whole)}>{busy ? "Undoing…" : "Undo"}</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {open && (list.length ? (
        <ul className="lines files">{list.map((f) => { const updated = links.includes(f); return (
          <li key={f.path}><div><strong>{f.change === "moved" ? `${short(f.from!)} to ${short(f.path)}` : short(f.path)}</strong><small>{updated ? "Links updated" : e.operation === "links" ? "Links updated" : DONE[f.change]}</small></div>
            <div className="buttons">{f.change !== "moved" && !updated && <button type="button" className="button small" aria-expanded={open === f.path} onClick={() => setOpen(open === f.path ? "all" : f.path)}>{open === f.path ? "Hide" : "Show"}</button>}
              {canEdit && !whole && e.previous && e.operation !== "imported" && <button type="button" className="button small" disabled={busy} onClick={() => void undo({ commit: e.commit, path: f.path })}>Undo</button>}</div>
            {open === f.path && <FileDiff vault={vault} file={f} newest={e} oldest={oldest} />}</li>
        ); })}{e.others > 0 && <li className="muted">and {count(e.others, "more file")}</li>}</ul>
      ) : single && <FileDiff key={e.commit + oldest.commit} vault={vault} file={single} newest={e} oldest={oldest} />)}
    </li>
  );
}

const FILTERS = [["", "Everything"], ["mcp", "By AI"], ["outside", "By other programs"]] as const;
type Found = { entries: RecentEntry[]; next: string | null };

/** Everything that changed in a vault, newest first. */
export function RecentPage({ vault, userId, canEdit, tick, say }: { vault: VaultInfo; userId: string; canEdit: boolean; tick: number; say: (text: string) => void }) {
  const [source, setSource] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [again, setAgain] = useState(0);
  const load = (before?: string) => api<Found>("GET", `/vaults/${vault.id}/recent${query({ limit: 100, ...(source && { source }), ...(before && { before }) })}`);
  useEffect(() => {
    let stale = false;
    load().then((first) => {
      if (stale) return;
      setError("");
      // Older pages stay on screen when something new arrives.
      setFound((old) => { const at = old && first.entries.length ? old.entries.findIndex((e) => e.commit === first.entries.at(-1)!.commit) : -1; return at < 0 ? first : { entries: [...first.entries, ...old!.entries.slice(at + 1)], next: old!.entries.length > at + 1 ? old!.next : first.next }; });
    }, (e) => { if (!stale) setError(messageOf(e)); });
    return () => { stale = true; };
  }, [vault.id, source, tick, again]);
  const changes = useMemo(() => changesOf(found?.entries ?? []), [found]);
  return (
    <Page title="Recent changes" intro="What changed in this vault, by you, an AI or another program. Undoing adds a new change, so nothing is lost.">
      <div className="segments filter" role="group" aria-label="Whose changes">{FILTERS.map(([key, label]) => <button key={key} type="button" aria-pressed={source === key} onClick={() => { setFound(null); setSource(key); }}>{label}</button>)}</div>
      {error && <p className="error" role="alert">{error}</p>}
      {found && !changes.length && !found.next && <div className="empty"><strong>Nothing here yet</strong><span>{source ? "No such changes are recorded in this vault." : "Changes to notes and files appear here."}</span></div>}
      <ul className="lines">{changes.map((c) => <Row key={c.oldest.commit} vault={vault.id} userId={userId} change={c} canEdit={canEdit} done={(text) => { say(text); setAgain((n) => n + 1); }} />)}</ul>
      {found?.next && <button type="button" className="button" onClick={() => load(found.next!).then((more) => setFound({ entries: [...found.entries, ...more.entries], next: more.next }), (e) => setError(messageOf(e)))}>Show older changes</button>}
    </Page>
  );
}
