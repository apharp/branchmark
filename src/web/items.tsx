import { useEffect, useState } from "react";
import { fillTemplate } from "../shared/dates.ts";
import { api, messageOf, query, type Listing } from "./api.ts";
import { templatesOf } from "./daily.ts";
import { isInside, join, nameOf, parentOf, title } from "./paths.ts";
import type { Item } from "./tree.tsx";
import { Dialog, Field, Form, Icon, count } from "./ui.tsx";

export type ItemDialog = { type: "new-note" | "new-folder"; folder: string; /** A name to start from. */ name?: string } | { type: "rename" | "move" | "trash"; item: Item; /** The folder a move starts from choosing. */ to?: string };

interface Props {
  vault: string;
  dialog: ItemDialog;
  close: () => void;
  /** Saves the open note if it is part of the item. Fails when that is not possible, or when text that is not saved would be lost. */
  settle: (item: Item, losing?: boolean) => Promise<void>;
  created: (item: Item) => void;
  moved: (from: string, to: string, links: LinksMoved | undefined) => void;
  trashed: (item: Item, id: string) => void;
}
const shown = (item: Item) => (item.kind === "note" ? title(item.path) : nameOf(item.path));
const parentName = (folder: string) => (folder ? `“${nameOf(folder)}”` : "the top of the vault");

export function ItemDialogs({ dialog, ...rest }: Props) {
  switch (dialog.type) {
    case "new-note": case "new-folder": return <Create {...rest} kind={dialog.type === "new-note" ? "note" : "folder"} folder={dialog.folder} start={dialog.name} />;
    case "rename": return <Rename {...rest} item={dialog.item} />;
    case "move": return <Move {...rest} item={dialog.item} start={dialog.to} />;
    case "trash": return <Trash {...rest} item={dialog.item} />;
  }
}
type Inner = Omit<Props, "dialog">;

/** A name typed by a person. The server checks the rest. */
const problem = (name: string) => (/[\\/]/.test(name) ? "Names cannot contain slashes." : name.startsWith(".") ? "Names cannot start with a dot." : "");
const fileName = (name: string, kind: Item["kind"]) => (kind === "note" ? `${name.trim().replace(/\.md$/i, "")}.md` : name.trim());

function Create({ vault, kind, folder, start = "", close, created }: Inner & { kind: Item["kind"]; folder: string; start?: string }) {
  const [name, setName] = useState(start);
  const [templates, setTemplates] = useState<string[]>([]);
  const [template, setTemplate] = useState("");
  useEffect(() => { if (kind === "note") templatesOf(vault).then((t) => setTemplates(t.templates), () => {}); }, []); // without them, an empty document still works
  const wrong = problem(name);
  return (
    <Dialog title={kind === "note" ? "New document" : "New folder"} onClose={close}>
      <Form submit="Create" cancel={close} disabled={!name.trim() || !!wrong} action={async () => {
        const path = join(folder, fileName(name, kind));
        const from = template && (await api<{ content: string }>("GET", `/vaults/${vault}/notes${query({ path: template })}`)).content;
        await (kind === "note" ? api("POST", `/vaults/${vault}/notes`, { path, content: fillTemplate(from, { title: title(path), now: new Date() }) }) : api("POST", `/vaults/${vault}/folders`, { path }));
        created({ path, kind });
      }}>
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required hint={wrong || `It will be in ${parentName(folder)}.`} />
        {templates.length > 0 && <label className="field"><span>Start from</span><select value={template} onChange={(e) => setTemplate(e.target.value)}><option value="">An empty document</option>{templates.map((t) => <option key={t} value={t}>{title(t)}</option>)}</select></label>}
      </Form>
    </Dialog>
  );
}

/** The revision that proves nothing changed since these numbers were shown. */
export interface About { revision: string; notes: number; others: string[] }
export async function examine(vault: string, item: Item): Promise<About> {
  if (item.kind === "folder") return api<About>("GET", `/vaults/${vault}/folders/inspect${query({ path: item.path })}`);
  const { revision } = await api<{ revision: string }>("GET", `/vaults/${vault}/${item.kind === "file" ? "attachments/inspect" : "notes"}${query({ path: item.path })}`);
  return item.kind === "file" ? { revision, notes: 0, others: [item.path] } : { revision, notes: 1, others: [] };
}

function useAbout({ vault, settle, item }: Inner & { item: Item }, losing = false) {
  const [about, setAbout] = useState<About | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { settle(item, losing).then(() => examine(vault, item)).then(setAbout, (e) => setError(messageOf(e))); }, []);
  return { about, error };
}

/** What happens to links in other notes. A move updates them unless told not to, and a deletion cannot. */
function Links({ vault, item, to, update, setUpdate }: { vault: string; item: Item; to: string | null; update?: boolean; setUpdate?: (update: boolean) => void }) {
  const [{ notes, left }, setNotes] = useState<LinkChanges>(NONE);
  useEffect(() => {
    let stale = false;
    if (to === item.path) { setNotes(NONE); return; }
    const timer = setTimeout(() => {
      linkChanges(vault, item, to).then((found) => { if (!stale) setNotes(found); }, () => {});
    }, 300);
    return () => { stale = true; clearTimeout(timer); };
  }, [vault, item.path, to]);
  if (!notes.length) return null;
  const list = (all: string[]) => <ul>{all.slice(0, 50).map((n) => <li key={n}>{n}</li>)}{all.length > 50 && <li>and {all.length - 50} more</li>}</ul>;
  const can = notes.filter((n) => !left.includes(n));
  const broken = setUpdate && update ? left : notes;
  return <>
    {setUpdate && can.length > 0 && <div className="update"><label className="check"><input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} />Update links in {count(can.length, "note")}</label>
      {update && <details><summary>Which notes</summary>{list(can)}</details>}</div>}
    {broken.length > 0 && <details className="notice"><summary>{count(broken.length, "note has links", "notes have links")} that will stop working{setUpdate && update ? " and cannot be updated now" : ""}.</summary>
      {list(broken)}{setUpdate && update && "Another program changed these, or they are too large. They can be updated by hand."}</details>}
  </>;
}

/** Notes whose links a move or deletion changes, and those among them that a move cannot update. */
interface LinkChanges { notes: string[]; left: string[] }
const NONE: LinkChanges = { notes: [], left: [] };
export const linkChanges = (vault: string, item: Item, to: string | null) => api<LinkChanges>("GET", `/vaults/${vault}/links${query({ path: item.path, ...(to !== null && { to }) })}`);

export interface LinksMoved { updated: string[]; left: string[]; pending: boolean }
export const move = (vault: string, item: Item, to: string, about: About, links = true) => api<{ links?: LinksMoved }>("POST", `/vaults/${vault}/move`, { path: item.path, kind: item.kind, expected: about.revision, to, links }).then((r) => r.links);
/** What to say about links after a move. */
export const aboutLinks = (links: LinksMoved | undefined) => !links ? "" : links.pending ? " Its links will be updated in a moment." :
  `${links.updated.length ? ` Links updated in ${count(links.updated.length, "note")}.` : ""}${links.left.length ? ` ${count(links.left.length, "note still has", "notes still have")} old links.` : ""}`;

function Rename(props: Inner & { item: Item }) {
  const { vault, item, close, moved } = props;
  const { about, error } = useAbout(props);
  const [name, setName] = useState(shown(item));
  const [update, setUpdate] = useState(true);
  const to = join(parentOf(item.path), fileName(name, item.kind));
  const wrong = problem(name);
  return (
    <Dialog title={`Rename “${shown(item)}”`} onClose={close}>
      <Form submit="Rename" cancel={close} disabled={!about || !name.trim() || !!wrong || to === item.path} action={async () => { moved(item.path, to, await move(vault, item, to, about!, update)); }}>
        <Field label="New name" value={name} onChange={(e) => setName(e.target.value)} autoFocus onFocus={(e) => e.target.select()} required hint={wrong} />
        {name.trim() && !wrong && <Links vault={vault} item={item} to={to} update={update} setUpdate={setUpdate} />}
        {error && <p className="error">{error}</p>}
      </Form>
    </Dialog>
  );
}

function Move(props: Inner & { item: Item; start?: string }) {
  const { vault, item, close, moved } = props;
  const { about, error } = useAbout(props);
  const [folder, setFolder] = useState(props.start ?? parentOf(item.path));
  const [folders, setFolders] = useState<string[]>([]);
  const [update, setUpdate] = useState(true);
  useEffect(() => {
    let stale = false;
    api<Listing>("GET", `/vaults/${vault}/tree${query({ path: folder })}`).then((l) => { if (!stale) setFolders(l.folders.map((f) => join(folder, f)).filter((f) => item.kind !== "folder" || !isInside(f, item.path))); }, () => {});
    return () => { stale = true; };
  }, [vault, folder]);
  const to = join(folder, nameOf(item.path));
  const parts = folder ? folder.split("/") : [];
  return (
    <Dialog title={`Move “${shown(item)}”`} onClose={close}>
      <Form submit={`Move to ${folder ? `“${nameOf(folder)}”` : "the top"}`} cancel={close} disabled={!about || to === item.path} action={async () => { moved(item.path, to, await move(vault, item, to, about!, update)); }}>
        <nav className="crumbs" aria-label="Destination">
          <button type="button" onClick={() => setFolder("")}>Top of the vault</button>
          {parts.map((p, i) => <span key={i}><span aria-hidden="true">/</span><button type="button" onClick={() => setFolder(parts.slice(0, i + 1).join("/"))}>{p}</button></span>)}
        </nav>
        <ul className="children picker">
          {folders.map((f) => <li key={f}><button type="button" onClick={() => setFolder(f)}><Icon name="folder" /><span>{nameOf(f)}</span><Icon name="chevron" size={16} /></button></li>)}
          {!folders.length && <li className="muted">No other folders in here.</li>}
        </ul>
        {item.kind === "folder" && about && <p className="muted">{count(about.notes, "note")}{about.others.length ? ` and ${count(about.others.length, "other file")}` : ""} will move with it.</p>}
        <Links vault={vault} item={item} to={to} update={update} setUpdate={setUpdate} />
        {error && <p className="error">{error}</p>}
      </Form>
    </Dialog>
  );
}

function Trash(props: Inner & { item: Item }) {
  const { vault, item, close, trashed } = props;
  const { about, error } = useAbout(props, true);
  return (
    <Dialog title={`Move “${shown(item)}” to the trash?`} onClose={close}>
      <Form submit="Move to trash" danger cancel={close} disabled={!about} action={async () => {
        const { id } = await api<{ id: string }>("POST", `/vaults/${vault}/trash`, { path: item.path, kind: item.kind, expected: about!.revision });
        trashed(item, id);
      }}>
        <p>{item.kind === "folder" && about ? `${count(about.notes, "note")}${about.others.length ? ` and ${count(about.others.length, "other file")}` : ""} will go with it. ` : ""}You can restore it from the trash at any time.</p>
        <Links vault={vault} item={item} to={null} />
        {error && <p className="error">{error}</p>}
      </Form>
    </Dialog>
  );
}
