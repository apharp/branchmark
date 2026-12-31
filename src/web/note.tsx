import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { EditorView } from "@codemirror/view";
import { HEADING, LIST, addLink, makeEditor, startLines, wrap } from "./editor.ts";
import { headings } from "./headings.ts";
import { History } from "./history.tsx";
import { folderUrl, parentOf, title, useHash } from "./paths.ts";
import { Reader } from "./reader.tsx";
import { lineDiff, type NoteSession } from "./session.ts";
import { Diff, Icon, IconButton, Link, useStored } from "./ui.tsx";

export type Mode = "source" | "read";
type Panel = "" | "outline" | "history";
const STATUS = { loading: "Opening", saved: "Saved", editing: "Editing", saving: "Saving", waiting: "Waiting for another program’s change to be recorded", offline: "Not saved: the server cannot be reached. Trying again", conflict: "Not saved: two versions", gone: "Not saved: the note is gone", failed: "Not saved" };

export function NotePage({ vault, userId, session, canEdit, phone, tick, mode, setMode, onMenu, say }: {
  vault: string; userId: string; session: NoteSession; canEdit: boolean; phone: boolean; tick: number; mode: Mode; setMode: (mode: Mode) => void; onMenu: (from: HTMLElement) => void; say: (text: string) => void;
}) {
  const version = useSyncExternalStore(session.subscribe, session.version);
  const hash = useHash();
  const [stored, setStored] = useStored<Panel>("panel", "");
  // On a phone the panel covers the note, so it never opens by itself.
  const [opened, setOpened] = useState<{ on: NoteSession; panel: Panel } | null>(null);
  const panel = !phone ? stored : opened?.on === session ? opened.panel : "";
  const setPanel = (next: Panel) => (phone ? setOpened({ on: session, panel: next }) : setStored(next));
  const host = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!session.loaded) return;
    const editor = makeEditor({ parent: host.current!, doc: session.doc, readOnly: !canEdit, label: `Markdown of ${title(session.path)}`, onEdit: (changes) => session.edit(changes), onSave: () => void session.save() });
    session.onReplace = editor.replace;
    setView(editor.view);
    return () => { session.onReplace = () => {}; editor.view.destroy(); };
  }, [session, session.loaded, canEdit]);
  const reading = mode === "read";
  useEffect(() => { if (view && !reading) { view.requestMeasure(); if (!phone) view.focus(); } }, [view, reading]);

  const text = useMemo(() => (reading || panel === "outline" ? session.doc.toString() : ""), [session, version, reading, panel]);
  const outline = useMemo(() => (panel === "outline" ? headings(text) : []), [panel, text]);
  const conflict = useMemo(() => (session.theirs ? lineDiff(session.theirs.doc, session.doc) : null), [session, version]);

  if (session.status === "loading") return <div className="page muted" role="status">Opening…</div>;
  if (!session.loaded) return (
    <div className="page"><div className="empty"><strong>{session.status === "gone" ? "There is no note here" : "This note cannot be shown"}</strong>
      <span>{session.status === "gone" ? "It may have been moved, renamed or put in the trash." : session.message}</span>
      <span><Link href={folderUrl(vault, parentOf(session.path))}>Go to its folder</Link> or <Link href={`/trash/${vault}`}>look in the trash</Link>.</span></div></div>
  );

  const tools = canEdit && !reading && view && (
    <div className="tools" role="toolbar" aria-label="Formatting" onMouseDown={(e) => e.preventDefault()}>
      <button type="button" aria-label="Bold" title="Bold" onClick={() => wrap("**")(view)}><b>B</b></button>
      <button type="button" aria-label="Italic" title="Italic" onClick={() => wrap("*")(view)}><i>I</i></button>
      <button type="button" aria-label="Heading" title="Heading" onClick={() => startLines("## ", HEADING)(view)}>H</button>
      <button type="button" aria-label="Link" title="Link" onClick={() => addLink(view)}><Icon name="link" /></button>
      <button type="button" aria-label="Code" title="Code" onClick={() => wrap("`")(view)}><Icon name="code" /></button>
      <button type="button" aria-label="List" title="List" onClick={() => startLines("- ", LIST)(view)}><Icon name="list" /></button>
      <button type="button" aria-label="Task list" title="Task list" onClick={() => startLines("- [ ] ", LIST)(view)}><Icon name="task" /></button>
    </div>
  );
  const toHeading = (n: number) => {
    if (phone) setPanel("");
    if (reading) return page.current?.querySelectorAll(".prose :is(h1,h2,h3,h4,h5,h6)")[n]?.scrollIntoView({ block: "start" });
    if (!view) return;
    const line = view.state.doc.line(Math.min(outline[n]!.line, view.state.doc.lines));
    view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: 16 }) });
    view.focus();
  };

  return (
    <div className="note">
      <div className="note-main">
        <div className="bar">
          {!phone && tools}
          <span role="status" className={`status ${session.status}`}>{canEdit || session.status !== "saved" ? <><span className="dot" />{STATUS[session.status]}{session.message && `: ${session.message}`}</> : "You can only read this vault"}</span>
          <div className="segments" role="group" aria-label="View">
            <button type="button" aria-pressed={!reading} onClick={() => setMode("source")}>{canEdit ? "Edit" : "Source"}</button>
            <button type="button" aria-pressed={reading} onClick={() => setMode("read")}>Read</button>
          </div>
          <div className="bar-icons">
            <IconButton icon="outline" label="Outline" on={panel === "outline"} onClick={() => setPanel(panel === "outline" ? "" : "outline")} />
            <IconButton icon="history" label="History" on={panel === "history"} onClick={() => setPanel(panel === "history" ? "" : "history")} />
            <IconButton icon="dots" label="More actions" onClick={(e) => onMenu(e.currentTarget)} />
          </div>
        </div>
        <div ref={page} className="scroll">
          {session.theirs && conflict !== null && (
            <section className="conflict" aria-label="Conflict">
              <h2>This note changed while you were typing</h2>
              <p>Someone else, or an AI, saved another version. Neither has been lost. Lines marked − are in the saved version, and lines marked + are in yours.</p>
              <Diff patch={conflict} />
              <div className="buttons">
                <button type="button" className="button primary" onClick={() => void session.keepMine()}>Keep mine</button>
                <button type="button" className="button" onClick={() => session.useTheirs()}>Use the saved version</button>
                <button type="button" className="button" onClick={() => void navigator.clipboard.writeText(session.doc.toString()).then(() => setCopied(true))}>{copied ? "Copied" : "Copy my text"}</button>
              </div>
              <p className="muted small">If you keep yours, the other version stays in the history.</p>
            </section>
          )}
          {session.status === "gone" && (
            <section className="conflict" aria-label="Note gone">
              <h2>This note was moved or deleted elsewhere</h2>
              <p>The text below is still here in this browser. {session.message}</p>
              <div className="buttons">{canEdit && <button type="button" className="button primary" onClick={() => void session.createAgain()}>Save it here again</button>}<Link className="button" href={folderUrl(vault, parentOf(session.path))}>Go to its folder</Link></div>
            </section>
          )}
          {reading && <div className="page">{text.trim() ? <Reader vault={vault} path={session.path} text={text} hash={hash} /> : <div className="empty"><strong>This document is empty</strong>{canEdit && <span><button type="button" className="text-button" onClick={() => setMode("source")}>Start writing</button></span>}</div>}</div>}
          <div ref={host} className="editor" hidden={reading} />
        </div>
        {phone && tools}
      </div>
      {panel === "outline" && (
        <aside className="aside" aria-label="Outline">
          <header><h2>Outline</h2><IconButton icon="close" label="Close outline" onClick={() => setPanel("")} /></header>
          {!outline.length && <p className="muted pad">Headings in this note will be listed here.</p>}
          <div className="outline">{outline.map((h, i) => <button key={i} type="button" style={{ paddingLeft: 10 + (h.level - 1) * 16 }} onClick={() => toHeading(i)}>{h.text || "(no text)"}</button>)}</div>
        </aside>
      )}
      {panel === "history" && <History key={session.path} vault={vault} userId={userId} session={session} tick={tick} canEdit={canEdit} close={() => setPanel("")} say={say} />}
    </div>
  );
}
