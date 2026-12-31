import { useEffect, useState } from "react";
import { cleanTag, tagKey } from "../shared/tags.ts";
import { api, messageOf, query } from "./api.ts";
import { nameOf, noteUrl, parentOf, tagUrl, title } from "./paths.ts";
import { Page } from "./pages.tsx";
import { Field, Icon, Link, count } from "./ui.tsx";

interface TagInfo { tag: string; notes: number }
interface Found { tags: TagInfo[]; unread: number; notes: string[] }

/** All tags of a vault, or one of them with its notes. A note with `#project/house` also counts for `#project`. */
export function TagsPage({ vault, tag, tick }: { vault: string; tag: string; tick: number }) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    let stale = false;
    Promise.all([api<Omit<Found, "notes">>("GET", `/vaults/${vault}/tags`), tag ? api<{ notes: string[] }>("GET", `/vaults/${vault}/tags/notes${query({ tag })}`) : { notes: [] }])
      .then(([all, { notes }]) => { if (!stale) { setFound({ ...all, notes }); setError(""); } }, (e) => { if (!stale) setError(messageOf(e)); });
    return () => { stale = true; };
  }, [vault, tag, tick]);
  const key = tagKey(tag);
  const level = key ? key.split("/").length : 0;
  const shown = found?.tags.filter((t) => (key ? tagKey(t.tag).startsWith(`${key}/`) : tagKey(t.tag).includes(tagKey(filter)))) ?? [];
  const parts = cleanTag(tag).split("/");
  return (
    <Page title={tag ? `#${cleanTag(tag)}` : "Tags"} intro={tag ? "Notes with this tag, or with one below it." : "Every tag in this vault, from the text of notes and from their properties."}>
      {tag && <nav className="crumbs" aria-label="Tags above this one"><Link href={tagUrl(vault)}>All tags</Link>{parts.slice(0, -1).map((p, i) => <span key={i}><span aria-hidden="true">/</span><Link href={tagUrl(vault, parts.slice(0, i + 1).join("/"))}>{p}</Link></span>)}</nav>}
      {error && <p className="error" role="alert">{error}</p>}
      {!found && !error && <p className="muted" role="status">Looking…</p>}
      {!tag && found && found.tags.length > 12 && <Field label="Find a tag" value={filter} onChange={(e) => setFilter(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />}
      {!tag && found && !found.tags.length && <div className="empty"><strong>No tags yet</strong><span>Type a word such as <code>#idea</code> in a note, or add <code>tags</code> to its properties.</span></div>}
      {!tag && found && found.tags.length > 0 && !shown.length && <p className="muted">No tag matches.</p>}
      {shown.length > 0 && <ul className="children" aria-label={tag ? "Tags below this one" : "Tags"}>{shown.map((t) => (
        <li key={t.tag} style={{ paddingLeft: (t.tag.split("/").length - level - 1) * 20 }}><Link href={tagUrl(vault, t.tag)}><span>#{t.tag}</span><small>{count(t.notes, "note")}</small></Link></li>
      ))}</ul>}
      {tag && found && (found.notes.length ? <section className="group" aria-label="Notes"><h2>{count(found.notes.length, "note")}</h2>
        <ul className="children">{found.notes.map((path) => <li key={path}><Link href={noteUrl(vault, path)} title={path}><Icon name="note" size={22} /><span>{title(path)}</span>{path.includes("/") && <small>{nameOf(parentOf(path))}</small>}</Link></li>)}</ul></section>
        : <div className="empty"><strong>No notes have this tag</strong><span>It may have been removed or renamed.</span></div>)}
      {found && found.unread > 0 && <p className="muted small">{count(found.unread, "note")} could not be checked, because {found.unread === 1 ? "it is" : "they are"} too large, {found.unread === 1 ? "takes" : "take"} too long to read, or {found.unread === 1 ? "is" : "are"} not plain text.</p>}
    </Page>
  );
}
