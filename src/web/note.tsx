import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { addFile, messageOf, type Saving } from "./api.ts";
import { readWiki } from "../shared/wiki.ts";
import { HEADING, LIST, addLink, addNoteLink, makeEditor, startLines, wrap, type Editor } from "./editor.ts";
import { linkTo } from "./files.ts";
import { headings, placeOf } from "./headings.ts";
import { History } from "./history.tsx";
import { Backlinks, bookOf, wikiAddress } from "./links.tsx";
import { destination, folderUrl, navigate, parentOf, title, useHash } from "./paths.ts";
import { Reader } from "./reader.tsx";
import { lineDiff, type NoteSession } from "./session.ts";
import { insertFiles } from "./uploads.ts";
import { Dialog, Diff, Form, Icon, IconButton, Link, useStored } from "./ui.tsx";

export type Mode = "live" | "source" | "read";
type Panel = "" | "outline" | "links" | "history";
const STATUS = { loading: "Opening", saved: "Saved", editing: "Editing", saving: "Saving", waiting: "Waiting for another program’s change to be recorded", offline: "Not saved: the server cannot be reached. Trying again", conflict: "Not saved: two versions", gone: "Not saved: the note is gone", failed: "Not saved" };

export function NotePage({ vault, userId, session, canEdit, phone, tick, mode: wanted, setMode, onMenu, onMissing, say, saving, outside }: {
  vault: string; userId: string; session: NoteSession; canEdit: boolean; phone: boolean; tick: number; mode: Mode; setMode: (mode: Mode) => void; onMenu: (from: HTMLElement) => void; /** Offers to make a note that a link names. */ onMissing: (target: string) => void; say: (text: string) => void; saving: Saving; /** Whether edits by other programs are recorded by themselves. */ outside: boolean;
}) {
  // Live preview is for writing, so without edit access the finished view takes its place.
  const mode = wanted === "live" && !canEdit ? "read" : wanted;
  const version = useSyncExternalStore(session.subscribe, session.version);
  const hash = useHash();
  const [stored, setStored] = useStored<Panel>("panel", "");
  // On a phone the panel covers the note, so it never opens by itself.
  const [opened, setOpened] = useState<{ on: NoteSession; panel: Panel } | null>(null);
  const panel = !phone ? stored : opened?.on === session ? opened.panel : "";
  const setPanel = (next: Panel) => (phone ? setOpened({ on: session, panel: next }) : setStored(next));
  const host = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const view = editor?.view;
  const shownMode = useRef(mode);
  const [copied, setCopied] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  const add = async (file: File) => {
    try {
      const { name, path } = await addFile(vault, file);
      return linkTo(session.path, path, name);
    } catch (error) { say(`“${file.name}” was not added. ${messageOf(error)}`); throw error; }
  };
  const follow = (href: string) => {
    const to = destination(vault, session.path, href);
    if (!to) return say("This link leads outside the vault, or to a file that cannot be opened here.");
    if (to.kind === "web" || to.kind === "file") return void window.open(to.url, "_blank", "noopener,noreferrer");
    navigate(to.url);
    if (to.path === session.path && to.hash) latest.current(to.hash);
  };
  const followWiki = async (inner: string) => {
    const wiki = readWiki(inner);
    try {
      const path = await bookOf(vault).find(session.path, wiki.target);
      if (path === null) return onMissing(wiki.target);
      const to = wikiAddress(vault, path, wiki);
      if (!to) return say("This file cannot be opened here.");
      if (to.kind === "file") return void window.open(to.url, "_blank", "noopener,noreferrer");
      navigate(to.url);
      if (path === session.path && wiki.heading) latest.current(encodeURIComponent(wiki.heading));
    } catch (error) { say(messageOf(error)); }
  };
  const latest = useRef<(name: string) => void>(() => {});
  useEffect(() => {
    if (!session.loaded) return;
    const made = makeEditor({ parent: host.current!, doc: session.doc, readOnly: !canEdit, label: `Text of ${title(session.path)}`, live: mode === "live", addFile: add,
      place: { vault, path: session.path, follow, followWiki: (inner) => void followWiki(inner) }, onEdit: (changes) => session.edit(changes), onSave: () => void session.save() });
    session.onReplace = made.replace;
    setEditor(made);
    return () => { session.onReplace = () => {}; made.view.destroy(); };
  }, [session, session.loaded, canEdit]);
  const reading = mode === "read";
  // An empty note is there to be written in. Any other opens as finished text, without showing Markdown at the cursor.
  useEffect(() => { if (editor && !reading && !phone && !session.doc.length) editor.view.focus(); }, [editor]);
  /** Changes the view, and stays at the same place in the note. */
  const line = useRef(1);
  useLayoutEffect(() => {
    const before = shownMode.current;
    shownMode.current = mode;
    if (!editor || before === mode) return;
    if (mode !== "read") {
      if (before !== "read") return editor.setLive(mode === "live");
      editor.setLive(mode === "live");
      editor.view.requestMeasure();
      if (!phone) editor.view.contentDOM.focus({ preventScroll: true });
      editor.goToLine(line.current);
    } else if (line.current > 1) {
      const blocks = [...page.current!.querySelectorAll<HTMLElement>(".prose > [data-line]")];
      (blocks.findLast((b) => Number(b.dataset.line) <= line.current) ?? blocks[0])?.scrollIntoView({ block: "start" });
    }
  }, [mode, editor]);
  useEffect(() => {
    const scroller = page.current;
    if (!scroller || !editor) return;
    const note = () => {
      if (shownMode.current !== "read") { line.current = editor.topLine(); return; }
      const { top } = scroller.getBoundingClientRect();
      const first = [...scroller.querySelectorAll<HTMLElement>(".prose > [data-line]")].find((b) => b.getBoundingClientRect().bottom > top + 16);
      line.current = scroller.scrollTop < 8 ? 1 : Number(first?.dataset.line ?? 1);
    };
    scroller.addEventListener("scroll", note, { passive: true });
    return () => scroller.removeEventListener("scroll", note);
  }, [editor]);
  const goToHeading = (name: string) => { const found = placeOf(session.doc.toString(), name); if (found) editor?.goToLine(found.line); };
  useEffect(() => { if (editor && hash && !reading) goToHeading(hash); }, [editor, hash]);

  latest.current = goToHeading;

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
      <button type="button" aria-label="Link to a note" title="Link to a note" onClick={() => addNoteLink(view)}><Icon name="wiki" /></button>
      <button type="button" aria-label="Code" title="Code" onClick={() => wrap("`")(view)}><Icon name="code" /></button>
      <button type="button" aria-label="List" title="List" onClick={() => startLines("- ", LIST)(view)}><Icon name="list" /></button>
      <button type="button" aria-label="Task list" title="Task list" onClick={() => startLines("- [ ] ", LIST)(view)}><Icon name="task" /></button>
      <button type="button" aria-label="Add a picture or file" title="Add a picture or file" onClick={() => picker.current?.click()}><Icon name="picture" /></button>
      <input ref={picker} type="file" multiple hidden aria-label="Files to add" onChange={(e) => {
        const files = [...e.target.files ?? []];
        e.target.value = "";
        if (files.length) void insertFiles(view, files, view.state.selection.main.to, add);
        view.focus();
      }} />
    </div>
  );
  const toHeading = (n: number) => {
    if (phone) setPanel("");
    if (reading) return page.current?.querySelectorAll(".prose :is(h1,h2,h3,h4,h5,h6)")[n]?.scrollIntoView({ block: "start" });
    editor?.view.contentDOM.focus({ preventScroll: true });
    editor?.goToLine(outline[n]!.line, true);
  };

  return (
    <div className="note">
      <div className="note-main">
        <div className="bar">
          {!phone && tools}
          <span role="status" className={`status ${session.status}`}>{canEdit || session.status !== "saved" ? <><span className="dot" />{session.status === "editing" && saving === "manual" ? "Not saved yet" : session.status === "waiting" && !outside ? "Not saved: accept the change another program made first" : STATUS[session.status]}{session.message && `: ${session.message}`}</> : "You can only read this vault"}</span>
          {canEdit && session.unsaved && ["editing", "offline", "failed"].includes(session.status) && <div className="buttons">
            {saving === "manual" && <button type="button" className="button small" onClick={() => setDiscarding(true)}>Discard</button>}
            <button type="button" className="button primary small" onMouseDown={(e) => e.preventDefault() /* the cursor stays in the note */} onClick={() => void session.save()}>Save</button></div>}
          <div className="segments" role="group" aria-label="View">
            {canEdit && <button type="button" aria-pressed={mode === "live"} onClick={() => setMode("live")}>Live</button>}
            <button type="button" aria-pressed={mode === "source"} onClick={() => setMode("source")}>Source</button>
            <button type="button" aria-pressed={reading} onClick={() => setMode("read")}>Read</button>
          </div>
          <div className="bar-icons">
            <IconButton icon="outline" label="Outline" on={panel === "outline"} onClick={() => setPanel(panel === "outline" ? "" : "outline")} />
            <IconButton icon="backlinks" label="Links to this note" on={panel === "links"} onClick={() => setPanel(panel === "links" ? "" : "links")} />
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
          {reading && <div className="page">{text.trim() ? <Reader vault={vault} path={session.path} text={text} hash={hash} onMissing={(inner) => void followWiki(inner)} /> : <div className="empty"><strong>This document is empty</strong>{canEdit && <span><button type="button" className="text-button" onClick={() => setMode("live")}>Start writing</button></span>}</div>}</div>}
          <div ref={host} className={`editor ${mode === "live" ? "prose-width" : ""}`} hidden={reading} />
        </div>
        {phone && tools}
      </div>
      {discarding && <Dialog title="Discard your edits?" onClose={() => setDiscarding(false)}>
        <Form submit="Discard" danger cancel={() => setDiscarding(false)} action={async () => { await session.discard(); setDiscarding(false); }}><p>The note goes back to its last saved version. Text you typed since then is lost.</p></Form>
      </Dialog>}
      {panel === "outline" && (
        <aside className="aside" aria-label="Outline">
          <header><h2>Outline</h2><IconButton icon="close" label="Close outline" onClick={() => setPanel("")} /></header>
          {!outline.length && <p className="muted pad">Headings in this note will be listed here.</p>}
          <div className="outline">{outline.map((h, i) => <button key={i} type="button" style={{ paddingLeft: 10 + (h.level - 1) * 16 }} onClick={() => toHeading(i)}>{h.text || "(no text)"}</button>)}</div>
        </aside>
      )}
      {panel === "links" && <Backlinks key={session.path} vault={vault} path={session.path} tick={tick} close={() => setPanel("")} />}
      {panel === "history" && <History key={session.path} vault={vault} userId={userId} session={session} tick={tick} canEdit={canEdit} close={() => setPanel("")} say={say} />}
    </div>
  );
}
