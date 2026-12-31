import { useEffect, useState, type ReactNode } from "react";
import type { Site } from "./app.tsx";
import { keepRequest } from "./connect.tsx";
import { api, messageOf, query, signedOut, type VaultInfo } from "./api.ts";
import { folderUrl, join, navigate } from "./paths.ts";
import { Field, Form, Icon, ago, count } from "./ui.tsx";

const Page = ({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) => (
  <main className="start">
    <div className="brand"><Icon name="logo" size={26} />Branchmark</div>
    <h1>{title}</h1>
    {intro && <p className="muted">{intro}</p>}
    {children}
  </main>
);

export function Setup({ code: needsCode, done }: { code: boolean; done: () => Promise<void> }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const short = [...password].length < 12;
  return (
    <Page title="Set up Branchmark" intro="Create your account. It exists only on this server, and you are its administrator.">
      <Form submit="Create account" disabled={!username || short || password !== again} action={async () => { await api("POST", "/setup", { username, password, code }); await done(); }}>
        <Field label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required hint="Letters, numbers, dots, dashes and underscores." />
        <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required hint={password && short ? `${12 - [...password].length} more to go. Use at least 12 characters.` : "At least 12 characters. A few unrelated words work well."} />
        <Field label="Password again" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required hint={again && again !== password ? "The two passwords are different." : undefined} />
        {needsCode && <Field label="Setup code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" required hint="The server printed it in its log when it started. It proves the server is yours." />}
      </Form>
    </Page>
  );
}

export function SignIn({ done, provider, notice }: { done: () => Promise<void>; provider: string | null; notice: string }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  return (
    <Page title="Sign in">
      {notice && <p className="notice" role="status">{notice}</p>}
      {provider && <Form submit={`Sign in with ${provider}`} action={async () => { const { url } = await api<{ url: string }>("POST", "/oidc/start"); keepRequest(); location.assign(url); }}><p className="muted">Or use your password below.</p></Form>}
      <Form submit="Sign in" action={async () => { await api("POST", "/session", { username, password }); await done(); }}>
        <Field label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required />
        <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      </Form>
    </Page>
  );
}

export function NewVault({ site }: { site: Site }) {
  const first = !site.vaults.length;
  const [way, setWay] = useState<"" | "empty" | "existing">("");
  const [name, setName] = useState("Notes");
  const [removed, setRemoved] = useState<Removed[]>([]);
  useEffect(() => { api<{ vaults: Removed[] }>("GET", "/vaults/removed").then((r) => setRemoved(r.vaults), () => {}); }, []);
  const finish = async (made: VaultInfo) => { await site.reload(); navigate(folderUrl(made.id, "")); };
  if (way === "existing") return <OpenFolder back={() => setWay("")} finish={finish} />;
  return (
    <Page title={first ? "Where are your notes?" : "Add a vault"} intro="A vault is one folder of Markdown notes, with its own history. You can have several.">
      {way === "" && <div className="choices">
        {site.user.admin && <button type="button" onClick={() => setWay("existing")}><Icon name="folder" size={22} /><span><strong>Open notes I already have</strong><span>Choose a folder of Markdown files. You see what is in it before anything happens.</span></span></button>}
        <button type="button" onClick={() => setWay("empty")}><Icon name="newFolder" size={22} /><span><strong>Start with an empty vault</strong><span>Good for trying things out.</span></span></button>
      </div>}
      {way === "empty" && <Form submit="Create vault" cancel={() => setWay("")} disabled={!name.trim()} action={async () => finish(await api<VaultInfo>("POST", "/vaults", { name }))}>
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={100} />
      </Form>}
      {way === "" && <RemovedVaults list={removed} done={finish} />}
      {first && way === "" && <button type="button" className="button" onClick={() => void api("DELETE", "/session").catch(() => {}).then(() => signedOut.dispatchEvent(new Event("signed-out")))}>Sign out</button>}
      {!first && way === "" && <button type="button" className="button" onClick={() => navigate("/")}>Back to your notes</button>}
    </Page>
  );
}

export interface Removed { id: string; name: string; folder: string; removed: string }
/** Vaults taken out of the app, whose folders are still on the server. */
export function RemovedVaults({ list, done }: { list: Removed[]; done: (vault: VaultInfo) => Promise<void> }) {
  const [error, setError] = useState("");
  if (!list.length) return null;
  return (
    <section className="group"><h2>Removed vaults</h2>
      <p className="muted">Their files are still on the server. Put one back to use it again, with the same people and tokens.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="lines">{list.map((v) => <li key={v.id}><Icon name="folder" /><div><strong>{v.name}</strong><small>Removed {ago(v.removed).toLowerCase()}. Folder: {v.folder}</small></div>
        <button type="button" className="button" aria-label={`Put back ${v.name}`} onClick={() => { setError(""); api<VaultInfo>("POST", `/vaults/removed/${v.id}`).then(done).catch((e) => setError(messageOf(e))); }}>Put back</button></li>)}</ul>
    </section>
  );
}

interface Places { places: string[]; folders: string[]; notes: number }
interface Preview { name: string; notes: number; folders: number; others: number; history: boolean; inPlace: string[]; copy: string[]; notices: string[] }

/** Finds an existing folder, shows what is in it, and opens it only when asked to. */
function OpenFolder({ back, finish }: { back: () => void; finish: (made: VaultInfo) => Promise<void> }) {
  const [at, setAt] = useState({ root: 0, path: "" });
  const [found, setFound] = useState<Places | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [looking, setLooking] = useState(false);
  const [copy, setCopy] = useState(true);
  const [name, setName] = useState("");
  useEffect(() => {
    let stale = false;
    setError(""); setFound((f) => f && { ...f, folders: [], notes: 0 });
    api<Places>("GET", `/places${query(at)}`).then((f) => { if (!stale) setFound(f); }, (e) => { if (!stale) setError(messageOf(e)); });
    return () => { stale = true; };
  }, [at]);

  if (preview) {
    const problems = copy ? preview.copy : preview.inPlace;
    return (
      <Page title={`Open “${preview.name}”`} intro={`${count(preview.notes, "note")} in ${count(preview.folders, "folder")}${preview.others ? `, and ${count(preview.others, "other file")}` : ""}. Nothing has been changed yet.`}>
        {preview.notices.map((n) => <p key={n} className="notice">{n}</p>)}
        <Form submit={copy ? "Copy and open" : "Open this folder"} busyText={copy ? "Copying…" : "Opening…"} cancel={() => setPreview(null)} disabled={problems.length > 0 || !name.trim()}
          action={async () => finish(await api<VaultInfo>("POST", "/places/open", { ...at, name, copy }))}>
          <fieldset className="options">
            <legend>How should Branchmark open it?</legend>
            <label><input type="radio" name="how" checked={copy} onChange={() => setCopy(true)} /><span><strong>Work on a copy (safest)</strong>
              <span>Your folder stays exactly as it is. Edits here do not reach it, and edits there do not reach here.{preview.history && " Its Git history stays with the original."}</span></span></label>
            <label><input type="radio" name="how" checked={!copy} onChange={() => setCopy(false)} /><span><strong>Use the folder itself</strong>
              <span>Edits change your real files, and other apps can keep using them. {preview.history ? "Branchmark adds commits to its existing Git history." : "Branchmark adds a hidden .git folder to keep history. Opening it changes no notes."}</span></span></label>
          </fieldset>
          {problems.map((p) => <p key={p} className="error">{p}{!copy && !preview.copy.length && " You can still work on a copy."}</p>)}
          <Field label="Name in Branchmark" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} />
        </Form>
      </Page>
    );
  }
  const parts = at.path ? at.path.split("/") : [];
  return (
    <Page title="Choose your notes folder" intro="Go to the folder that holds your notes. Looking around changes nothing.">
      {found && !found.places.length ? <p className="notice">This server has not been told where existing notes may be. Set OPEN_FROM in its settings, then restart it.</p> : <>
        {found && found.places.length > 1 && <label className="field"><span>Look in</span><select value={at.root} onChange={(e) => setAt({ root: Number(e.target.value), path: "" })}>{found.places.map((p, i) => <option key={i} value={i}>{p}</option>)}</select></label>}
        <nav className="crumbs" aria-label="Chosen folder">
          <button type="button" onClick={() => setAt({ ...at, path: "" })}>{found?.places[at.root] ?? "…"}</button>
          {parts.map((p, i) => <span key={i}><span aria-hidden="true">/</span><button type="button" onClick={() => setAt({ ...at, path: parts.slice(0, i + 1).join("/") })}>{p}</button></span>)}
        </nav>
        <ul className="children picker">
          {found?.folders.map((f) => <li key={f}><button type="button" onClick={() => setAt({ ...at, path: join(at.path, f) })}><Icon name="folder" /><span>{f}</span><Icon name="chevron" size={16} /></button></li>)}
          {found && !found.folders.length && !error && <li className="muted">No folders in here.</li>}
        </ul>
        {error && <p className="error" role="alert">{error}</p>}
      </>}
      <div className="buttons">
        <button type="button" className="button" onClick={back}>Back</button>
        <button type="button" className="button primary" disabled={looking || !found?.places.length} onClick={async () => {
          setLooking(true); setError("");
          try { const p = await api<Preview>("GET", `/places/preview${query(at)}`); setName(p.name); setCopy(true); setPreview(p); } catch (e) { setError(messageOf(e)); } finally { setLooking(false); }
        }}>{looking ? "Looking…" : `Choose “${parts.at(-1) ?? found?.places[at.root] ?? ""}”`}</button>
        {found && found.notes > 0 && <span className="muted">{count(found.notes, "note")} directly inside</span>}
      </div>
    </Page>
  );
}
