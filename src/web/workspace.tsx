import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Site, Theme } from "./app.tsx";
import { ApiError, api, messageOf, query, signedOut, vaultLabel, type Listing, type Nightly, type VaultEvent, type VaultInfo } from "./api.ts";
import { openToday } from "./daily.ts";
import { useDrag, type Drag } from "./drag.ts";
import { isAttachment, isPicture } from "./files.ts";
import { BrokenLinks, bookOf } from "./links.tsx";
import { ItemDialogs, aboutLinks, examine, linkChanges, move, type ItemDialog } from "./items.tsx";
import { NotePage, type Mode } from "./note.tsx";
import { Outside, Page, TrashPage, type Held } from "./pages.tsx";
import { RecentPage } from "./recent.tsx";
import { Settings } from "./settings.tsx";
import { ancestors, fileUrl, folderUrl, isInside, join, nameOf, navigate, noteUrl, parentOf, settingsUrl, tagUrl, title, type Route } from "./paths.ts";
import { Search } from "./search.tsx";
import { Side } from "./side.tsx";
import { NoteSession, draftKeys, draftPaths, moveDrafts, watchDrafts } from "./session.ts";
import { TagsPage } from "./tags.tsx";
import { Tree, type Item } from "./tree.tsx";
import { Dialog, Icon, IconButton, Link, Menu, count, useMedia, useStored, type MenuAt } from "./ui.tsx";

type VaultRoute = Extract<Route, { vault: string }>;

export function Workspace({ site, vault, route: anyRoute, notice, noticed }: { site: Site; vault: VaultInfo; route: Route; /** Something to say once. */ notice: string; noticed: () => void }) {
  const route = anyRoute as VaultRoute;
  const canEdit = vault.access === "edit";
  const phone = useMedia("(max-width: 759px)");
  const [listings, setListings] = useState(new Map<string, Listing>());
  const [open, setOpen] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(`branchmark:open:${vault.id}`) ?? "[]") as string[]); } catch { return new Set(); } });
  const [session, setSession] = useState<NoteSession | null>(null);
  const [mode, setMode] = useStored<Mode>("view", "live");
  const latestMode = useRef(mode);
  /** The view last used for writing. */
  const writing = useRef<Mode>("live");
  latestMode.current = mode;
  if (mode !== "read") writing.current = mode;
  const [side, setSide] = useStored<"shown" | "hidden">("side", "shown");
  const [drawer, setDrawer] = useState(false);
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [dialog, setDialog] = useState<ItemDialog | null>(null);
  const [leaving, setLeaving] = useState(0);
  const [toast, setToast] = useState<{ text: string; action?: { label: string; go: () => void } } | null>(null);
  const [held, setHeld] = useState<Held[]>([]);
  const [backupProblem, setBackupProblem] = useState("");
  useEffect(() => {
    if (!site.user.admin) return;
    const look = () => { api<{ nightly: Nightly | null }>("GET", "/status/nightly").then(({ nightly }) => setBackupProblem(nightly?.problem ?? ""), () => {}); };
    look();
    const timer = setInterval(look, 30 * 60_000);
    return () => clearInterval(timer);
  }, [site.user.admin, anyRoute.page === "settings"]);
  const [missing, setMissing] = useState(false);
  const [tick, setTick] = useState(0);
  const drafts = useSyncExternalStore(watchDrafts, () => draftPaths(site.user.id, vault.id).sort().join("\n")).split("\n").filter(Boolean);
  const latestSite = useRef(site);
  latestSite.current = site;
  const toastTimer = useRef(0);

  const say = useCallback((text: string, action?: { label: string; go: () => void }) => {
    clearTimeout(toastTimer.current);
    setToast({ text, action });
    toastTimer.current = window.setTimeout(() => setToast(null), action ? 8_000 : 4_000);
  }, []);

  useEffect(() => { if (notice) { say(notice); noticed(); } }, [notice]);

  // What event handlers need to see as it is now.
  const now = useRef({ route, session, open, listings });
  now.current = { route, session: now.current.session, open, listings };

  const load = useCallback(async (path: string) => {
    try {
      const found = await api<Listing>("GET", `/vaults/${vault.id}/tree${query({ path })}`);
      setListings((all) => new Map(all).set(path, found));
    } catch (error) {
      if (error instanceof ApiError && ["NOT_FOUND", "PATH_INVALID"].includes(error.code)) {
        setListings((all) => { const next = new Map(all); next.delete(path); return next; });
        const at = now.current.route;
        if (at.page === "folder" && at.path === path) setMissing(true);
      }
    }
  }, [vault.id]);
  const loadHeld = useCallback(() => {
    if (canEdit) api<{ held: Held[] }>("GET", `/vaults/${vault.id}/outside`).then((r) => setHeld(r.held), () => {});
  }, [vault.id, canEdit]);

  /** A link names a note that is not there: offers to make it, where the link would then lead. */
  const makeMissing = (target: string) => {
    if (!canEdit || isAttachment(target)) return say(`There is no ${isAttachment(target) ? "file" : "note"} called “${target}”.`);
    const from = now.current.session ? parentOf(now.current.session.path) : "";
    const parts = target.replace(/\.md$/i, "").split("/").filter((p) => p !== ".");
    const name = parts.pop() ?? "";
    const base = /^\.\.?\//.test(target) || (!target.includes("/") && from) ? from.split("/").filter(Boolean) : [];
    for (const part of parts) if (part === "..") base.pop(); else if (part) base.push(part);
    setDialog({ type: "new-note", folder: base.join("/"), name });
  };

  /** Loads the folders that are on screen again. */
  const reload = useCallback(() => {
    const { route: at, open: all } = now.current;
    const wanted = new Set(["", ...[...all].filter((p) => ancestors(p).every((a) => all.has(a)))]);
    if (at.page === "folder") wanted.add(at.path);
    for (const path of wanted) void load(path);
  }, [load]);

  const remember = useCallback((change: (open: Set<string>) => Set<string>) => setOpen((old) => {
    const next = change(old);
    localStorage.setItem(`branchmark:open:${vault.id}`, JSON.stringify([...next]));
    return next;
  }), [vault.id]);
  const toggle = useCallback((path: string, on: boolean) => {
    if (on) void load(path);
    remember((old) => { const next = new Set(old); on ? next.add(path) : next.delete(path); return next; });
  }, [load, remember]);

  const closeSession = useCallback((old: NoteSession) => {
    void old.close().then((saved) => { if (!saved && old.status !== "gone") say(`Your last edits to “${title(old.path)}” are not saved yet. They are kept in this browser. Open the note to finish.`); });
  }, [say]);

  // One session per open note. Opening another note saves and closes this one.
  const path = "path" in route ? route.path : null;
  useEffect(() => {
    const old = now.current.session;
    if (route.page === "note" && old?.path === route.path) return; // it moved, and the address followed
    if (old) closeSession(old);
    const next = route.page === "note" ? new NoteSession(vault.id, site.user.id, route.path, () => latestSite.current.user.saving) : null;
    now.current.session = next;
    setSession(next);
    void next?.load();
  }, [route.page, path]);
  useEffect(() => () => { const old = now.current.session; now.current.session = null; if (old) closeSession(old); }, []);

  // A save that waits for another program's change needs the notice about it, which nothing else may have asked for.
  useEffect(() => {
    let was = "";
    return session?.subscribe(() => { if (session.status === "waiting" && was !== "waiting") loadHeld(); was = session.status; });
  }, [session, loadHeld]);

  // Show where we are in the tree.
  useEffect(() => {
    setMissing(false); setDrawer(false);
    if (path === null) return;
    const needed = [...ancestors(path), ...(route.page === "folder" && path ? [path] : [])];
    for (const p of needed) if (!now.current.listings.has(p) || p === path) void load(p);
    if (needed.some((p) => !now.current.open.has(p))) remember((old) => new Set([...old, ...needed]));
  }, [route.page, path]);
  useEffect(() => { document.title = path ? `${title(path)} · Branchmark` : "Branchmark"; }, [path]);

  /** Keeps the open page on an item that moved. Safe to repeat. */
  const follow = useCallback((from: string, to: string) => {
    const { session: s, route: at } = now.current;
    const moved = (p: string) => to + p.slice(from.length);
    remember((old) => new Set([...old].map((p) => (isInside(p, from) ? moved(p) : p))));
    if (s && isInside(s.path, from)) { s.moveTo(moved(s.path)); navigate(noteUrl(vault.id, s.path), { replace: true }); }
    moveDrafts(site.user.id, vault.id, from, to);
    if (!(s && isInside(s.path, to)) && at.page === "folder" && isInside(at.path, from)) navigate(folderUrl(vault.id, moved(at.path)), { replace: true });
  }, [vault.id, remember]);

  // Live changes. Everything on screen is checked after connecting, because earlier notices are not repeated.
  useEffect(() => {
    let source: EventSource | null = null;
    let again = 0;
    let soon = 0;
    let stopped = false;
    let moved = true; // whether files may have come, gone or moved
    const refresh = () => { reload(); loadHeld(); if (moved) bookOf(vault.id).changed(); moved = false; setTick((t) => t + 1); };
    const later = () => { clearTimeout(soon); soon = window.setTimeout(refresh, 150); };
    const connect = () => {
      source = new EventSource(`/api/vaults/${vault.id}/events`);
      source.onopen = () => { moved = true; refresh(); void now.current.session?.check(); };
      source.onerror = () => {
        if (source?.readyState !== EventSource.CLOSED || stopped) return; // otherwise the browser tries again itself
        again = window.setTimeout(() => { void latestSite.current.reload(); connect(); }, 5_000); // access to the vault may have ended
      };
      source.addEventListener("change", (message) => {
        const event = JSON.parse((message as MessageEvent<string>).data) as VaultEvent;
        const open = now.current.session;
        if (event.operation !== "save" || event.from === null) moved = true;
        if (event.operation === "move") follow(event.from!, event.to!);
        else if (open && (event.paths.includes(open.path) || [event.from, event.to].some((p) => p && isInside(open.path, p)))) void open.check(event.revision);
        later();
      });
    };
    refresh();
    connect();
    return () => { stopped = true; source?.close(); clearTimeout(again); clearTimeout(soon); };
  }, [vault.id]);

  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => { const s = now.current.session; if (!s) return; if (s.leaving()) event.preventDefault(); void s.rest(); };
    // A file dropped beside the editor would otherwise replace the app with that file.
    const stray = (event: DragEvent) => { if (event.dataTransfer?.types.includes("Files") && !event.defaultPrevented) { event.preventDefault(); if (event.type === "dragover") event.dataTransfer.dropEffect = (event.target as Element).closest?.(".cm-editor") ? "copy" : "none"; } };
    const hide = () => { if (document.hidden) void now.current.session?.rest(); };
    const keys = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || document.querySelector("dialog[open]")) return;
      if (event.key === "k") { event.preventDefault(); setSearching(true); }
      if (event.key === "e" && now.current.session) { event.preventDefault(); setMode(latestMode.current === "read" ? writing.current : "read"); }
      if (event.key === "s") { event.preventDefault(); void now.current.session?.save(); }
    };
    addEventListener("beforeunload", leave); document.addEventListener("visibilitychange", hide); addEventListener("keydown", keys); addEventListener("dragover", stray); addEventListener("drop", stray);
    return () => { removeEventListener("beforeunload", leave); document.removeEventListener("visibilitychange", hide); removeEventListener("keydown", keys); removeEventListener("dragover", stray); removeEventListener("drop", stray); };
  }, []);

  const settle = async (item: Item, losing = false) => {
    const s = now.current.session;
    if (site.user.saving === "manual") await s?.rest(); // a move takes the draft along
    if (losing || site.user.saving === "manual") {
      const [draft] = losing ? draftPaths(site.user.id, vault.id).filter((p) => isInside(p, item.path) && !(site.user.saving === "auto" && p === s?.path)) : [];
      if (draft) throw new ApiError("UNSAVED", `“${title(draft)}” has edits that are not saved. Open it, and save or discard them first.`);
      if (site.user.saving === "manual") return;
    }
    // The open note may also hold links that a move updates.
    if (s?.loaded && !(await s.save()) && isInside(s.path, item.path)) throw new ApiError("UNSAVED", "The open note has edits that are not saved yet. Settle that first.");
  };
  /** Moves a dropped item at once, unless there is something to decide first. */
  const dropInto = async (item: Item, folder: string) => {
    const to = join(folder, nameOf(item.path));
    const go = async (it: Item, target: string, about: Awaited<ReturnType<typeof examine>>) => { const links = await move(vault.id, it, target, about); follow(it.path, target); reload(); return aboutLinks(links); };
    try {
      await settle(item);
      const about = await examine(vault.id, item);
      if (about.notes + about.others.length > 20 || (await linkChanges(vault.id, item, to)).left.length) return setDialog({ type: "move", item, to: folder });
      const links = await go(item, to, about);
      const back = async () => { const now = { ...item, path: to }; await settle(now); await go(now, item.path, await examine(vault.id, now)); say("Moved back."); };
      say(`Moved to ${folder ? `“${nameOf(folder)}”` : "the top of the vault"}.${links}`, { label: "Undo", go: () => void back().catch((e) => say(messageOf(e))) });
    } catch (error) { say(messageOf(error)); }
  };
  const drag = useDrag(canEdit, (item, folder) => void dropInto(item, folder));
  const duplicate = async (item: Item) => {
    try {
      await settle(item, true);
      const { content } = await api<{ content: string }>("GET", `/vaults/${vault.id}/notes${query({ path: item.path })}`);
      for (let n = 1; ; n++) {
        const to = join(parentOf(item.path), `${title(item.path)} copy${n > 1 ? ` ${n}` : ""}.md`);
        try { await api("POST", `/vaults/${vault.id}/notes`, { path: to, content }); return navigate(noteUrl(vault.id, to)); }
        catch (error) { if (!(error instanceof ApiError && error.code === "ALREADY_EXISTS") || n > 50) throw error; }
      }
    } catch (error) { say(messageOf(error)); }
  };
  const today = async () => {
    try {
      const { path, made } = await openToday(vault.id, canEdit);
      if (made && latestMode.current === "read") setMode("live");
      navigate(noteUrl(vault.id, path));
    } catch (error) { say(messageOf(error)); }
  };
  const signOut = async (deleteDrafts: boolean) => {
    if (deleteDrafts) for (const key of draftKeys(site.user.id)) localStorage.removeItem(key);
    await api("DELETE", "/session").catch(() => {});
    signedOut.dispatchEvent(new Event("signed-out"));
  };
  const askSignOut = async () => {
    await now.current.session?.rest();
    const left = draftKeys(site.user.id).length;
    left ? setLeaving(left) : void signOut(false);
  };

  const itemMenu = (item: Item, from: HTMLElement) => {
    const copyPath = { label: "Copy path", go: () => void navigator.clipboard.writeText(item.path).then(() => say("Path copied."), () => say(item.path)) };
    const change = [{ label: "Rename", go: () => setDialog({ type: "rename", item }) }, { label: "Move", go: () => setDialog({ type: "move", item }) }];
    const trash = { label: "Move to trash", danger: true, separated: true, go: () => setDialog({ type: "trash", item }) };
    setMenu({ from, items: item.kind === "folder"
      ? [...(canEdit ? [{ label: "New document", go: () => setDialog({ type: "new-note", folder: item.path }) }, { label: "New folder", go: () => setDialog({ type: "new-folder", folder: item.path }) }, ...change] : []), copyPath, ...(canEdit ? [trash] : [])]
      : [...(canEdit ? [...change, ...(item.kind === "note" ? [{ label: "Duplicate", go: () => void duplicate(item) }] : [])] : []), copyPath, ...(canEdit ? [trash] : [])] });
  };
  const vaultMenu = (from: HTMLElement) => setMenu({ from, items: [
    ...site.vaults.map((v) => ({ label: vaultLabel(v), checked: v.id === vault.id, go: () => navigate(folderUrl(v.id, "")) })),
    { label: "Add a vault", separated: true, go: () => navigate("/new") },
    { label: "Recent changes", separated: true, go: () => navigate(`/recent/${vault.id}`) },
    { label: "Tags", go: () => navigate(tagUrl(vault.id)) },
    { label: "Broken links", go: () => navigate(`/links/${vault.id}`) },
    { label: "Trash", go: () => navigate(`/trash/${vault.id}`) },
    { label: "Settings", go: () => navigate(settingsUrl(vault.id)) },
    { label: "Sign out", go: () => void askSignOut() },
  ] });
  const themeMenu = (from: HTMLElement) => setMenu({ from, items: ([["system", "Same as this device"], ["light", "Light"], ["dark", "Dark"]] as [Theme, string][])
    .map(([theme, label]) => ({ label, checked: site.theme === theme, go: () => site.setTheme(theme) })) });

  const folder = route.page === "folder" ? route.path : route.page === "note" ? parentOf(route.path) : "";
  const newNote = () => setDialog({ type: "new-note", folder });
  const newFolder = () => setDialog({ type: "new-folder", folder });
  const current: Item | null = path ? { path, kind: route.page as Item["kind"] } : null;
  const files = (
    <>
      <div className="side-head">
        <Link href={folderUrl(vault.id, "")} title={`Top of ${vault.name}`}>{vault.name}</Link>
        <IconButton icon="today" label="Today’s note" onClick={() => void today()} />
        {canEdit && <><IconButton icon="newNote" label="New document" onClick={newNote} /><IconButton icon="newFolder" label="New folder" onClick={newFolder} /></>}
        {phone ? <IconButton icon="close" label="Close files" onClick={() => setDrawer(false)} /> : <IconButton icon="side" label="Hide files" onClick={() => setSide("hidden")} />}
      </div>
      <Tree vault={vault.id} listings={listings} open={open} toggle={toggle} current={current} onMenu={itemMenu} phone={phone} drag={drag} drafts={drafts} />
    </>
  );
  const crumbs = path ? path.split("/") : [];
  const up = path ? parentOf(path) : null;

  return (
    <div className={`app ${phone ? "phone" : ""}`}>
      <header className="top">
        {phone ? <>
          <IconButton icon="menu" label="Files" onClick={() => setDrawer(true)} />
          {up !== null ? <Link className="up" href={folderUrl(vault.id, up)}><Icon name="back" /><span>{up ? nameOf(up) : vault.name}</span></Link> : <span className="up">{route.page === "folder" ? vault.name : ""}</span>}
          <IconButton icon="search" label="Search" onClick={() => setSearching(true)} />
          <IconButton icon="dots" label="Vaults and settings" onClick={(e) => vaultMenu(e.currentTarget)} />
        </> : <>
          <div className="top-left"><button type="button" className="vault" aria-label="Vaults and settings" onClick={(e) => vaultMenu(e.currentTarget)}><span className="logo"><Icon name="logo" size={22} /></span>Branchmark<Icon name="down" size={14} /></button></div>
          <button type="button" className="search-button" onClick={() => setSearching(true)}><Icon name="search" size={16} /><span>Search notes</span><kbd>{/Mac|iP/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd></button>
          <div className="top-right"><IconButton icon="theme" label="Light or dark" onClick={(e) => themeMenu(e.currentTarget)} /></div>
        </>}
      </header>
      <div className="middle">
        {!phone && side === "shown" && <Side>{files}</Side>}
        <main>
          {!phone && <div className="where">
            {side === "hidden" && <IconButton icon="side" label="Show files" onClick={() => setSide("shown")} />}
            <nav className="crumbs" aria-label="Location">
              <Link href={folderUrl(vault.id, "")}>{vault.name}</Link>
              {crumbs.map((c, i) => <span key={i}><span aria-hidden="true">/</span>{i < crumbs.length - 1 ? <Link href={folderUrl(vault.id, crumbs.slice(0, i + 1).join("/"))}>{c}</Link> : <span aria-current="page">{route.page === "note" ? title(c) : c}</span>}</span>)}
            </nav>
          </div>}
          {backupProblem && route.page !== "settings" && <div className="banner"><span>{backupProblem}</span><Link href={settingsUrl(vault.id, "server")}>Show</Link></div>}
          {held.length > 0 && route.page !== "outside" && <div className="banner"><span>{count(held.length, "change")} made outside Branchmark {held.length === 1 ? "needs" : "need"} your decision.</span><Link href={`/outside/${vault.id}`}>Review</Link></div>}
          {route.page === "note" && session && session.path === route.path && <NotePage key={session.path} vault={vault.id} userId={site.user.id} session={session} canEdit={canEdit} phone={phone} tick={tick} mode={mode} setMode={setMode} onMissing={makeMissing} say={say} saving={site.user.saving} outside={vault.outside}
            onMenu={(from) => itemMenu({ path: session.path, kind: "note" }, from)} />}
          {route.page === "folder" && <FolderPage key={route.path} vault={vault} path={route.path} listing={listings.get(route.path)} missing={missing} canEdit={canEdit} newNote={newNote} newFolder={newFolder} onMenu={itemMenu} drag={drag} />}
          {route.page === "recent" && <RecentPage key={vault.id} vault={vault} userId={site.user.id} canEdit={canEdit} tick={tick} say={say} />}
          {route.page === "links" && <BrokenLinks vault={vault.id} tick={tick} page={(title, intro, children) => <Page title={title} intro={intro}>{children}</Page>} />}
          {route.page === "tags" && <TagsPage key={route.tag} vault={vault.id} tag={route.tag} tick={tick} />}
          {route.page === "trash" && <TrashPage vault={vault} canEdit={canEdit} tick={tick} say={say} />}
          {route.page === "outside" && <Outside vault={vault} held={held} reload={loadHeld} say={say} />}
          {route.page === "settings" && <Settings site={site} vault={vault} section={route.section} say={say} signOut={() => void askSignOut()} />}
        </main>
      </div>
      {phone && drawer && <Dialog title="Files" onClose={() => setDrawer(false)}><div className="drawer">{files}</div></Dialog>}
      {searching && <Search vault={vault.id} folder={folder} close={() => setSearching(false)} />}
      {menu && <Menu key={menu.items[0]?.label} {...menu} onClose={() => setMenu(null)} />}
      {dialog && <ItemDialogs vault={vault.id} dialog={dialog} close={() => setDialog(null)} settle={settle}
        created={(item) => { setDialog(null); reload(); if (item.kind === "note" && mode === "read") setMode("live"); navigate(item.kind === "note" ? noteUrl(vault.id, item.path) : folderUrl(vault.id, item.path)); }}
        moved={(from, to, links) => { setDialog(null); follow(from, to); reload(); say((parentOf(from) === parentOf(to) ? "Renamed." : `Moved to ${parentOf(to) || "the top of the vault"}.`) + aboutLinks(links)); }}
        trashed={(item, id) => {
          setDialog(null);
          if (path !== null && isInside(path, item.path)) navigate(folderUrl(vault.id, parentOf(item.path)));
          reload();
          say("Moved to the trash.", { label: "Undo", go: () => void api("POST", `/vaults/${vault.id}/trash/restore`, { id }).then(() => { reload(); say("Restored."); }, (e) => say(messageOf(e))) });
        }} />}
      {leaving > 0 && <Dialog title="Some text is not saved" onClose={() => setLeaving(0)}>
        <p>{count(leaving, "note has", "notes have")} edits that are not saved. They are kept in this browser, where anyone who uses it could read them.</p>
        <div className="buttons"><button type="button" className="button" onClick={() => setLeaving(0)}>Stay</button><button type="button" className="button danger" onClick={() => void signOut(true)}>Delete them and sign out</button><button type="button" className="button primary" onClick={() => void signOut(false)}>Keep them and sign out</button></div>
      </Dialog>}
      {toast && <div className="toast" role="status"><span>{toast.text}</span>{toast.action && <button type="button" onClick={() => { toast.action!.go(); }}>{toast.action.label}</button>}</div>}
    </div>
  );
}

function FolderPage({ vault, path, listing, missing, canEdit, newNote, newFolder, onMenu, drag }: {
  vault: VaultInfo; path: string; listing: Listing | undefined; missing: boolean; canEdit: boolean; newNote: () => void; newFolder: () => void; onMenu: (item: Item, from: HTMLElement) => void; drag: Drag;
}) {
  if (missing) return <div className="scroll"><div className="page"><div className="empty"><strong>There is no folder here</strong><span>It may have been moved, renamed or put in the trash.</span><Link href={folderUrl(vault.id, "")}>Go to the top of the vault</Link></div></div></div>;
  const items: Item[] = [...(listing?.folders ?? []).map((n): Item => ({ path: join(path, n), kind: "folder" })), ...(listing?.notes ?? []).map((n): Item => ({ path: join(path, n), kind: "note" })),
    ...(listing?.files ?? []).map((n): Item => ({ path: join(path, n), kind: "file" }))];
  return (
    <div className="scroll"><div className="page">
      <div className="folder-head"><h1>{path ? nameOf(path) : vault.name}</h1>
        {canEdit && <div className="buttons"><button type="button" className="button" onClick={newFolder}><Icon name="newFolder" />New folder</button><button type="button" className="button primary" onClick={newNote}><Icon name="newNote" />New document</button></div>}</div>
      {listing && (items.length ? (
        <ul className="children">{items.map((item) => (
          <li key={`${item.kind}:${item.path}`} className={item.kind} {...drag.source(item)} {...(item.kind === "folder" ? drag.target(item.path) : {})} onContextMenu={(e) => { e.preventDefault(); onMenu(item, e.currentTarget); }}>
            {item.kind === "file" ? <a href={fileUrl(vault.id, item.path)} target="_blank" rel="noopener noreferrer" draggable={false}><Icon name={isPicture(item.path) ? "picture" : "file"} size={22} /><span>{nameOf(item.path)}</span></a>
              : <Link href={item.kind === "folder" ? folderUrl(vault.id, item.path) : noteUrl(vault.id, item.path)} draggable={false}><Icon name={item.kind} size={22} /><span>{item.kind === "folder" ? nameOf(item.path) : title(item.path)}</span>{item.kind === "folder" && <Icon name="chevron" size={16} />}</Link>}
            <button type="button" className="icon" aria-label={`Actions for ${item.kind === "note" ? title(item.path) : nameOf(item.path)}`} onClick={(e) => onMenu(item, e.currentTarget)}><Icon name="dots" size={16} /></button>
          </li>
        ))}</ul>
      ) : <div className="empty"><strong>Nothing in this folder yet</strong><span>{canEdit ? `New documents and folders you create here are saved inside ${path ? `“${nameOf(path)}”` : "this vault"}.` : "It has no notes or folders."}</span></div>)}
    </div></div>
  );
}
