import { useEffect, useState, type ReactNode } from "react";
import type { Site } from "./app.tsx";
import { dailyPath, type Layout } from "../shared/dates.ts";
import { api, messageOf, vaultLabel, type Nightly, type Saving, type User, type VaultInfo } from "./api.ts";
import type { Templates } from "./daily.ts";
import { Page } from "./pages.tsx";
import { folderUrl, navigate, noteUrl, settingsUrl, title } from "./paths.ts";
import { draftPaths } from "./session.ts";
import { RemovedVaults, type Removed } from "./start.tsx";
import { Dialog, Field, Form, Icon, Link, ago, count } from "./ui.tsx";

type Say = (text: string) => void;
interface Props { site: Site; vault: VaultInfo; say: Say }
const Group = ({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) => <section className="group" aria-label={title}><h2>{title}</h2>{intro && <p className="muted">{intro}</p>}{children}</section>;
const Problem = ({ text }: { text: string }) => (text ? <p className="error" role="alert">{text}</p> : null);
const passwordHint = (password: string) => (password && [...password].length < 12 ? `${12 - [...password].length} more to go. Use at least 12 characters.` : "At least 12 characters. A few unrelated words work well.");

/** Loads something for a page, and again on demand. */
function useLoaded<T>(url: string): [T | null, () => Promise<void>, string, (value: T) => void] {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const load = () => api<T>("GET", url).then((v) => { setValue(v); setError(""); }, (e) => setError(messageOf(e)));
  useEffect(() => { setValue(null); void load(); }, [url]);
  return [value, load, error, setValue];
}

export function Settings({ section, signOut, ...props }: Props & { section: string; signOut: () => void }) {
  const { site, vault } = props;
  const tabs: [string, string][] = [["", "Account"], ["vaults", "Vaults"], ["ai", "AI access"], ...(site.user.admin ? [["users", "Users"], ["server", "Server"]] as [string, string][] : [])];
  return (
    <Page title="Settings" intro={`Signed in as ${site.user.username}.`}>
      <nav className="tabs" aria-label="Settings">{tabs.map(([key, label]) => <Link key={key} href={settingsUrl(vault.id, key)} aria-current={section === key || (section === "vault" && key === "vaults") ? "page" : undefined}>{label}</Link>)}</nav>
      {section === "vaults" ? <VaultList {...props} /> : section === "vault" ? <OneVault {...props} /> : section === "ai" ? <Tokens {...props} />
        : section === "users" && site.user.admin ? <Users {...props} /> : section === "server" && site.user.admin ? <Server {...props} /> : <Account {...props} signOut={signOut} />}
    </Page>
  );
}

function Account({ site, vault, say, signOut }: Props & { signOut: () => void }) {
  const { user, provider } = site;
  const [error, setError] = useState("");
  const [asking, setAsking] = useState<"" | "password" | "provider">("");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const ask = (what: typeof asking) => { setCurrent(""); setNext(""); setAgain(""); setAsking(what); };
  const setSaving = async (saving: Saving) => { setError(""); try { await api("PATCH", "/account", { saving }); await site.reload(); } catch (e) { setError(messageOf(e)); } };
  const drafts = site.vaults.flatMap((v) => draftPaths(user.id, v.id).map((path) => ({ vault: v, path })));
  return (
    <>
      <Group title="Saving notes">
        <Problem text={error} />
        <fieldset className="options"><legend className="muted">Every save is one entry in the history. Ctrl or Cmd+S always saves at once.</legend>
          <label><input type="radio" name="saving" checked={user.saving === "auto"} onChange={() => void setSaving("auto")} /><span><strong>Automatic</strong><span>After a minute without typing, when you leave the note, and at least every 10 minutes.</span></span></label>
          <label><input type="radio" name="saving" checked={user.saving === "manual"} onChange={() => void setSaving("manual")} /><span><strong>Manual</strong><span>Only when you save. Until then your edits stay in this browser, and the note is marked in the sidebar. Other devices and AI apps see the last saved version.</span></span></label>
        </fieldset>
        {drafts.length > 0 && <><p>{count(drafts.length, "note has", "notes have")} edits that only this browser holds:</p>
          <ul className="lines">{drafts.map((d) => <li key={d.vault.id + d.path}><Icon name="note" /><div><strong>{title(d.path)}</strong><small>{vaultLabel(d.vault)}</small></div><Link className="button" href={noteUrl(d.vault.id, d.path)}>Open</Link></li>)}</ul></>}
      </Group>
      <Group title="Signing in">
        <ul className="lines">
          <li><div><strong>Password</strong><small>Changing it signs you out everywhere else. API tokens keep working.</small></div><button type="button" className="button" onClick={() => ask("password")}>Change password</button></li>
          {(provider || user.linked) && <li><div><strong>{provider ? `Sign in with ${provider}` : "Sign-in service"}</strong><small>{user.linked ? "Connected. Your password works too." : "Not connected. Your password always works too."}</small></div>
            {user.linked ? <button type="button" className="button" onClick={() => void api("DELETE", "/account/provider").then(site.reload).then(() => say("Disconnected."), (e) => setError(messageOf(e)))}>Disconnect</button> : <button type="button" className="button" onClick={() => ask("provider")}>Connect</button>}</li>}
        </ul>
        <div className="buttons"><button type="button" className="button" onClick={signOut}>Sign out</button></div>
      </Group>
      {asking === "password" && <Dialog title="Change password" onClose={() => ask("")}>
        <Form submit="Change password" cancel={() => ask("")} disabled={!current || [...next].length < 12 || next !== again} action={async () => { await api("POST", "/account/password", { current, password: next }); ask(""); say("Password changed."); }}>
          <Field label="Present password" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus required />
          <Field label="New password" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required hint={passwordHint(next)} />
          <Field label="New password again" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required hint={again && again !== next ? "The two passwords are different." : undefined} />
        </Form>
      </Dialog>}
      {asking === "provider" && <Dialog title={`Connect ${provider}`} onClose={() => ask("")}>
        <Form submit="Continue" cancel={() => ask("")} disabled={!current} action={async () => { location.assign((await api<{ url: string }>("POST", "/account/provider", { password: current })).url); }}>
          <p>You sign in there once, and come back here. Whoever can use that account can then sign in as you.</p>
          <Field label="Your Branchmark password" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" autoFocus required />
        </Form>
      </Dialog>}
    </>
  );
}

function VaultList({ site, say }: Props) {
  const [removed, load] = useLoaded<{ vaults: Removed[] }>("/vaults/removed");
  return (
    <>
      <Group title="Your vaults" intro="A vault is private until its owner shares it.">
        <ul className="lines">{site.vaults.map((v) => <li key={v.id}><Icon name="folder" /><div><strong>{v.name}</strong><small>{v.owner ? "Yours" : `Shared by ${v.ownerName}`}, {v.access === "edit" ? "read and edit" : "read only"}</small></div>
          <div className="buttons"><button type="button" className="button" aria-label={`Manage ${v.name}`} onClick={() => navigate(settingsUrl(v.id, "vault"))}>{v.owner ? "Manage" : "Details"}</button><button type="button" className="button" aria-label={`Open ${v.name}`} onClick={() => navigate(folderUrl(v.id, ""))}>Open</button></div></li>)}</ul>
        <div className="buttons"><button type="button" className="button" onClick={() => navigate("/new")}>Add a vault</button></div>
      </Group>
      <RemovedVaults list={removed?.vaults ?? []} done={async (v) => { await site.reload(); await load(); say(`${v.name} is back.`); }} />
    </>
  );
}

function OneVault({ site, vault, say }: Props) {
  const [name, setName] = useState(vault.name);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState("");
  const back = async (text: string) => { await site.reload(); say(text); };
  if (!vault.owner) return (
    <Group title={vault.name} intro={`${vault.ownerName} shares this vault with you. You can ${vault.access === "edit" ? "read and edit" : "only read"} it.`}>
      <div className="buttons"><button type="button" className="button" onClick={() => setEnding(true)}>Leave this vault</button></div>
      {ending && <Dialog title={`Leave “${vault.name}”?`} onClose={() => setEnding(false)}><Form submit="Leave" danger cancel={() => setEnding(false)} action={async () => { await api("DELETE", `/vaults/${vault.id}/members/${site.user.id}`); await back("You left the vault."); }}>
        <p>You can no longer open it, and your API tokens for it stop working. Only {vault.ownerName} can let you in again.</p></Form></Dialog>}
    </Group>
  );
  return (
    <>
      <Group title={vault.name}>
        <Form submit="Rename" disabled={!name.trim() || name.trim() === vault.name} action={async () => { await api("PATCH", `/vaults/${vault.id}`, { name }); await back("Renamed."); }}>
          <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} hint="Its folder on the server keeps its name." />
        </Form>
      </Group>
      <Group title="Edits by other programs"><Problem text={error} />
        <label className="check"><input type="checkbox" checked={vault.outside} onChange={(e) => { setError(""); void api("PATCH", `/vaults/${vault.id}`, { outside: e.target.checked }).then(() => back("Changed."), (x) => setError(messageOf(x))); }} />Allow outside edits</label>
        <p className="muted small">Branchmark looks for changes made by Obsidian, sync tools and other programs every few seconds, and records them. Turn it off if only Branchmark changes these notes, which saves that work. A change made anyway is never overwritten: it waits until you accept it.</p>
      </Group>
      <NoteLayout key={`layout:${vault.id}`} vault={vault} say={say} />
      <People site={site} vault={vault} say={say} />
      <GitCopy key={vault.id} vault={vault} say={say} />
      <Group title="Remove this vault" intro="It disappears from Branchmark for everyone. No file is deleted, and you can put it back under Vaults.">
        <div className="buttons"><button type="button" className="button" onClick={() => setEnding(true)}>Remove from Branchmark</button></div>
      </Group>
      {ending && <Dialog title={`Remove “${vault.name}”?`} onClose={() => setEnding(false)}><Form submit="Remove" danger cancel={() => setEnding(false)} action={async () => { await api("DELETE", `/vaults/${vault.id}`); await back(`${vault.name} was removed. You can put it back in Settings.`); }}>
        <p>Its notes and history stay on the server. Until you put it back, nobody can open it, its API tokens stop working, and nothing is copied to its Git repository.</p></Form></Dialog>}
    </>
  );
}

/** Where templates and daily notes are kept. */
function NoteLayout({ vault, say }: Omit<Props, "site">) {
  const [found, , failed, set] = useLoaded<Templates>(`/vaults/${vault.id}/templates`);
  const [edited, setEdited] = useState<Layout | null>(null);
  const layout = edited ?? found?.layout;
  if (!found || !layout) return failed ? <Problem text={failed} /> : null;
  const change = (part: Partial<Layout>) => setEdited({ ...layout, ...part });
  const today = dailyPath({ ...layout, daily: layout.daily.trim().replace(/^\/+|\/+$/g, "") }, new Date());
  const templates = [...new Set([...found.templates, ...(layout.dailyTemplate ? [layout.dailyTemplate] : [])])];
  return (
    <Group title="Templates and daily notes" intro={<>A new document can start from any note in the templates folder. <code>{"{{title}}"}</code>, <code>{"{{date}}"}</code> and <code>{"{{time}}"}</code> in a template are filled in.</>}>
      <Form submit="Save" disabled={!edited || !today} action={async () => {
        await api("PATCH", `/vaults/${vault.id}`, { layout });
        set(await api<Templates>("GET", `/vaults/${vault.id}/templates`)); setEdited(null); say("Saved.");
      }}>
        <Field label="Templates folder" value={layout.templates} onChange={(e) => change({ templates: e.target.value })} autoComplete="off" spellCheck={false} />
        <Field label="Daily notes folder" value={layout.daily} onChange={(e) => change({ daily: e.target.value })} autoComplete="off" spellCheck={false} hint="Leave it empty for the top of the vault." />
        <Field label="Name of a daily note" value={layout.dailyName} onChange={(e) => change({ dailyName: e.target.value })} autoComplete="off" spellCheck={false} required hint={today ? `Today’s would be ${today.replace(/\.md$/, "")}. The letters mean the same as in Obsidian.` : "Use letters such as YYYY, MM and DD, and put other words in [brackets]."} />
        <label className="field"><span>Daily notes start from</span><select value={layout.dailyTemplate ?? ""} onChange={(e) => change({ dailyTemplate: e.target.value || null })}><option value="">An empty document</option>{templates.map((t) => <option key={t} value={t}>{title(t)}</option>)}</select></label>
      </Form>
    </Group>
  );
}

interface Member { id: string; username: string; access: "read" | "edit"; owner: boolean }
function People({ vault, say }: Props) {
  const [found, load, failed, set] = useLoaded<{ members: Member[] }>(`/vaults/${vault.id}/members`);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [username, setUsername] = useState("");
  const [access, setAccess] = useState<Member["access"]>("read");
  const share = async (username: string, access: Member["access"]) => set(await api("POST", `/vaults/${vault.id}/members`, { username, access }));
  return (
    <Group title="People" intro="Access covers the whole vault, with its history and trash. Notes that need other readers belong in another vault.">
      <Problem text={error || failed} />
      <ul className="lines">{found?.members.map((m) => <li key={m.id}><div><strong>{m.username}</strong>{m.owner && <small>Owner</small>}</div>
        {!m.owner && <div className="buttons"><select aria-label={`What ${m.username} may do`} value={m.access} onChange={(e) => { setError(""); share(m.username, e.target.value as Member["access"]).then(() => say(`Changed what ${m.username} may do.`), (x) => { setError(messageOf(x)); void load(); }); }}><option value="read">Can read</option><option value="edit">Can edit</option></select>
          <button type="button" className="button" aria-label={`Remove ${m.username}`} onClick={() => setRemoving(m)}>Remove</button></div>}</li>)}</ul>
      <div className="buttons"><button type="button" className="button" onClick={() => { setUsername(""); setAccess("read"); setAdding(true); }}>Share with someone</button></div>
      {adding && <Dialog title={`Share “${vault.name}”`} onClose={() => setAdding(false)}>
        <Form submit="Share" cancel={() => setAdding(false)} disabled={!username.trim()} action={async () => { await share(username, access); setAdding(false); say("Shared."); }}>
          <Field label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} autoFocus required hint="They need an account on this server." />
          <fieldset className="options"><legend>What may they do?</legend>
            <label><input type="radio" name="share" checked={access === "read"} onChange={() => setAccess("read")} /><span><strong>Read</strong><span>View and search every note, old version and deleted note.</span></span></label>
            <label><input type="radio" name="share" checked={access === "edit"} onChange={() => setAccess("edit")} /><span><strong>Edit</strong><span>Also change, move and trash notes. Every change is in the history under their name.</span></span></label></fieldset>
        </Form>
      </Dialog>}
      {removing && <Dialog title={`Remove ${removing.username}?`} onClose={() => setRemoving(null)}>
        <Form submit="Remove" danger cancel={() => setRemoving(null)} action={async () => { await api("DELETE", `/vaults/${vault.id}/members/${removing.id}`); setRemoving(null); await load(); say("Removed."); }}><p>They can no longer open this vault, and their API tokens for it are deleted. Text they already copied stays with them.</p></Form>
      </Dialog>}
    </Group>
  );
}

interface Remote { on: boolean; publicKey: string | null; hostKeys: string[]; current: boolean; url?: string; pushedAt?: string | null; error?: string | null; failedAt?: string | null }
function GitCopy({ vault, say }: Omit<Props, "site">) {
  const base = `/vaults/${vault.id}/remote`;
  const [remote, load, failed, set] = useLoaded<Remote>(base);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  // The first copy runs on its own, so look again until it is there.
  useEffect(() => { if (remote?.on && !remote.current && !remote.error) { const timer = setTimeout(() => void load(), 3_000); return () => clearTimeout(timer); } }, [remote]);
  const run = async (work: () => Promise<unknown>) => { setBusy(true); setError(""); try { await work(); } catch (e) { setError(messageOf(e)); } finally { setBusy(false); await load(); } };
  return (
    <Group title="Copy to a private Git repository" intro="Branchmark sends every new version there within a minute. It never overwrites, deletes or brings back anything. Files that Git does not track, accounts and sharing are not in it.">
      <Problem text={error || failed} />
      {remote && !remote.on && !remote.publicKey && <div className="buttons"><button type="button" className="button" disabled={busy} onClick={() => void run(() => api("POST", `${base}/key`))}>Set up a copy</button></div>}
      {remote && !remote.on && remote.publicKey && <ol className="steps">
        <li>Make a new, private and empty repository, for example on GitHub. Leave out the README. Each vault needs its own.</li>
        <li><div>Add this public key to it with write access. On GitHub that is Settings, Deploy keys, and “Allow write access”.</div>
          <code className="secret">{remote.publicKey}</code>
          <div className="buttons"><button type="button" className="button" onClick={() => void navigator.clipboard.writeText(remote.publicKey!).then(() => say("Key copied."))}>Copy key</button></div>
          <small>It is safe to share. The secret half stays on this server.</small></li>
        <li><Form submit="Check and start" busyText="Checking…" cancel={() => void run(() => api("DELETE", base))} disabled={!url.trim()} action={async () => { set(await api<Remote>("POST", base, { url })); }}>
          <Field label="Repository address" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="git@github.com:you/notes.git" autoComplete="off" spellCheck={false} required hint="Every note and every old version is sent there, including text you deleted since." /></Form></li>
      </ol>}
      {remote?.on && <>
        <ul className="lines"><li><div><strong>{remote.url}</strong>
          <small>{remote.current ? "Up to date" : remote.pushedAt ? "Newer versions are waiting to be sent" : "Sending the first copy"}{remote.pushedAt && `. Last sent ${ago(remote.pushedAt).toLowerCase()}`}</small>
          {remote.hostKeys.map((k) => <small key={k}>The other server’s fingerprint: <code>{k}</code></small>)}</div></li></ul>
        {remote.error && <p className="notice">{remote.error}{remote.failedAt && ` Last tried ${ago(remote.failedAt).toLowerCase()}.`}</p>}
        <div className="buttons"><button type="button" className="button" disabled={busy} onClick={() => void run(async () => { set(await api<Remote>("POST", `${base}/push`)); })}>{busy ? "Sending…" : "Send now"}</button><button type="button" className="button" onClick={() => setEnding(true)}>Turn off</button></div>
      </>}
      {ending && <Dialog title="Stop copying?" onClose={() => setEnding(false)}><Form submit="Turn off" danger cancel={() => setEnding(false)} action={async () => { await api("DELETE", base); setEnding(false); await load(); say("Turned off."); }}>
        <p>What was sent stays in the repository. The key is deleted here, so remove it there too.</p></Form></Dialog>}
    </Group>
  );
}

interface Token { id: string; name: string; vaultId: string; access: "read" | "edit"; expires: string | null; lastUsed: string | null }
const DAYS: [string, number | null][] = [["30 days", 30], ["90 days", 90], ["1 year", 365], ["Never", null]];
const day = (time: string) => new Date(time).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
function Tokens({ site, vault, say }: Props) {
  const [found, load, failed] = useLoaded<{ tokens: Token[] }>("/tokens");
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState("");
  const [removing, setRemoving] = useState<Token | null>(null);
  const [name, setName] = useState("");
  const [vaultId, setVaultId] = useState(vault.id);
  const [days, setDays] = useState(1);
  const [access, setAccess] = useState<Token["access"]>("read");
  const readOnly = site.vaults.find((v) => v.id === vaultId)?.access !== "edit";
  const about = (t: Token) => {
    const v = site.vaults.find((v) => v.id === t.vaultId);
    const over = t.expires !== null && Date.parse(t.expires) <= Date.now();
    return <><small>{v ? vaultLabel(v) : "A vault you cannot open now"}, {t.access === "edit" ? "can read and edit" : "can only read"}</small>
      <small className={over ? "error" : ""}>{t.lastUsed ? `Last used ${ago(t.lastUsed).toLowerCase()}` : "Not used yet"}. {t.expires === null ? "Never expires" : `${over ? "Expired" : "Expires"} on ${day(t.expires)}`}.</small></>;
  };
  return (
    <Group title="AI access" intro={<>An API token lets one AI app use one vault. Connect the app to <code>{location.origin}/mcp</code> and give it the token.</>}>
      <Problem text={failed} />
      <ul className="lines">{found?.tokens.map((t) => <li key={t.id}><div><strong>{t.name}</strong>{about(t)}</div><button type="button" className="button" onClick={() => setRemoving(t)}>Revoke</button></li>)}</ul>
      <div className="buttons"><button type="button" className="button" onClick={() => { setName(""); setAccess("read"); setMade(""); setAdding(true); }}>New API token</button></div>
      {adding && <Dialog title="New API token" onClose={() => setAdding(false)}>
        {made ? <>
          <p>Copy it now. It is not shown again.</p>
          <code className="secret">{made}</code>
          <div className="buttons"><button type="button" className="button" onClick={() => setAdding(false)}>Done</button><button type="button" className="button primary" onClick={() => void navigator.clipboard.writeText(made).then(() => say("Token copied."))}>Copy</button></div>
        </> : <Form submit="Create token" cancel={() => setAdding(false)} disabled={!name.trim()} action={async () => {
          setMade((await api<{ token: string }>("POST", "/tokens", { vaultId, name, access: readOnly ? "read" : access, days: DAYS[days]![1] })).token);
          await load();
        }}>
          <Field label="Which app is it for?" value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code" autoFocus required maxLength={100} hint="Its edits appear in the history under this name." />
          <label className="field"><span>Vault</span><select value={vaultId} onChange={(e) => setVaultId(e.target.value)}>{site.vaults.map((v) => <option key={v.id} value={v.id}>{vaultLabel(v)}</option>)}</select></label>
          <label className="field"><span>Expires after</span><select value={days} onChange={(e) => setDays(Number(e.target.value))}>{DAYS.map(([label], i) => <option key={label} value={i}>{label}</option>)}</select><small>The app then needs a new token. You can revoke this one at any time.</small></label>
          <fieldset className="options"><legend>What may it do?</legend>
            <label><input type="radio" name="access" checked={access === "read" || readOnly} onChange={() => setAccess("read")} /><span><strong>Read and search</strong></span></label>
            <label><input type="radio" name="access" checked={access === "edit" && !readOnly} disabled={readOnly} onChange={() => setAccess("edit")} /><span><strong>Read, create and edit</strong><span>Every edit is in the history and can be undone.</span></span></label></fieldset>
        </Form>}
      </Dialog>}
      {removing && <Dialog title={`Revoke “${removing.name}”?`} onClose={() => setRemoving(null)}>
        <Form submit="Revoke" danger cancel={() => setRemoving(null)} action={async () => { await api("DELETE", `/tokens/${removing.id}`); setRemoving(null); await load(); say("Revoked."); }}>
          <p>The app using it loses access at once. This cannot be undone, but you can make a new token.</p>
        </Form>
      </Dialog>}
    </Group>
  );
}

interface Person extends Pick<User, "id" | "username" | "admin" | "linked"> { disabled: boolean }
function Users({ site, say }: Props) {
  const [found, load, failed] = useLoaded<{ users: Person[] }>("/users");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<Person | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const change = (user: Person, what: { disabled?: boolean; admin?: boolean }, done: string) => { setError(""); void api("PATCH", `/users/${user.id}`, what).then(() => say(done), (e) => setError(messageOf(e))).then(load); };
  const newPassword = <Field label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required hint={`${passwordHint(password)} Tell it to them in person. They can change it in Settings.`} />;
  return (
    <Group title="Users" intro="Each user has their own private vaults. Administrators manage users and the server, but cannot open other people’s vaults in Branchmark.">
      <Problem text={error || failed} />
      <ul className="lines">{found?.users.map((u) => <li key={u.id}><div><strong>{u.username}</strong><small>{[u.id === site.user.id && "You", u.admin && "Administrator", u.disabled && "Disabled", u.linked && `Signs in with ${site.provider ?? "a sign-in service"} too`].filter(Boolean).join(", ") || "User"}</small></div>
        {u.id !== site.user.id && <div className="buttons">
          <button type="button" className="button" aria-label={`Set password of ${u.username}`} onClick={() => { setPassword(""); setResetting(u); }}>Set password</button>
          {!u.disabled && <button type="button" className="button" aria-label={`${u.admin ? "Make an ordinary user of" : "Make an administrator of"} ${u.username}`} onClick={() => change(u, { admin: !u.admin }, u.admin ? `${u.username} is an ordinary user now.` : `${u.username} is an administrator now.`)}>{u.admin ? "Make ordinary" : "Make admin"}</button>}
          <button type="button" className="button" aria-label={`${u.disabled ? "Enable" : "Disable"} ${u.username}`} onClick={() => change(u, { disabled: !u.disabled }, u.disabled ? `${u.username} can sign in again.` : `${u.username} is signed out and cannot sign in.`)}>{u.disabled ? "Enable" : "Disable"}</button></div>}</li>)}</ul>
      <p className="muted small">Disabling someone signs them out and stops their API tokens. Their vaults stay as they are.</p>
      <div className="buttons"><button type="button" className="button" onClick={() => { setUsername(""); setPassword(""); setAdding(true); }}>Add a user</button></div>
      {adding && <Dialog title="Add a user" onClose={() => setAdding(false)}><Form submit="Add user" cancel={() => setAdding(false)} disabled={!username.trim() || [...password].length < 12} action={async () => { await api("POST", "/users", { username, password }); setAdding(false); await load(); say("Added."); }}>
        <Field label="Username" value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} autoFocus required hint="Letters, numbers, dots, dashes and underscores." />
        {newPassword}
      </Form></Dialog>}
      {resetting && <Dialog title={`Set the password of ${resetting.username}`} onClose={() => setResetting(null)}><Form submit="Set password" cancel={() => setResetting(null)} disabled={[...password].length < 12} action={async () => { await api("POST", `/users/${resetting.id}/password`, { password }); setResetting(null); await load(); say("Password set."); }}>
        <p>They are signed out everywhere{resetting.linked && `, and have to connect ${site.provider ?? "the sign-in service"} again`}. Their API tokens keep working.</p>
        {newPassword}
      </Form></Dialog>}
    </Group>
  );
}

interface Disk { free: number; total: number }
interface Status {
  version: string; started: string; backup: { made: string; complete: boolean } | null; nightly: Nightly | null; users: number; disk: { vaults: Disk; state: Disk };
  vaults: { id: string; name: string | null; ownerName: string; problem: string | null; held: number; remote: { pushedAt: string | null; error: string | null; current: boolean } | null }[];
}
const size = (bytes: number) => { const units = ["B", "KB", "MB", "GB", "TB"]; let n = 0; while (bytes >= 1000 && n < 4) { bytes /= 1000; n++; } return `${bytes.toLocaleString("en", { maximumFractionDigits: bytes < 10 && n ? 1 : 0 })} ${units[n]}`; };
/** When the server makes backups on its own. */
function NightlyBackups({ nightly, say, reload }: { nightly: Nightly; say: Say; reload: () => Promise<void> }) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [on, setOn] = useState(nightly.on);
  const [at, setAt] = useState(nightly.at);
  const [keep, setKeep] = useState(String(nightly.keep));
  const same = on === nightly.on && at === nightly.at && Number(keep) === nightly.keep && (!on || zone === nightly.zone);
  return (
    <Group title="Nightly backups" intro="Copies every vault, its history, the accounts and the tokens into the server’s backup folder. Backups are not encrypted, so keep a copy on another device in a safe place.">
      {!nightly.possible && <p>This server has no folder for backups yet. Set <code>BACKUP_TO</code> to one, and restart it.</p>}
      <Problem text={nightly.problem ?? ""} />
      {(nightly.possible || nightly.on) && <Form submit="Save" disabled={same || !at || !(Number.isInteger(Number(keep)) && Number(keep) >= 1 && Number(keep) <= 365)} action={async () => {
        await api("PATCH", "/status/nightly", { on, at, zone, keep: Number(keep) }); await reload(); say(on && !nightly.on ? "Nightly backups are on. The first one is being made now." : "Saved.");
      }}>
        <label className="check"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /><span>Make a backup every night</span></label>
        {on && <><Field label="Time" type="time" value={at} onChange={(e) => setAt(e.target.value)} required hint={`In ${zone.replaceAll("_", " ")}. If the server is off then, the backup is made when it is on again.`} />
          <Field label="How many to keep" type="number" min={1} max={365} value={keep} onChange={(e) => setKeep(e.target.value)} required hint="Older nightly backups are deleted. Backups made with the command stay." /></>}
      </Form>}
      {nightly.running && <p className="muted" role="status">A backup is being made.</p>}
    </Group>
  );
}

function Server({ site, say }: Props) {
  const [status, load, failed] = useLoaded<Status>("/status");
  if (!status) return failed ? <Problem text={failed} /> : <p className="muted" role="status">Checking…</p>;
  const { backup, disk } = status;
  const low = (d: Disk) => d.free < 1e9 || d.free < d.total * .03;
  const sameDisk = disk.vaults.total === disk.state.total && Math.abs(disk.vaults.free - disk.state.free) < 1e7;
  const space = (label: string, d: Disk) => <li><div><strong>{label}</strong><small className={low(d) ? "error" : ""}>{size(d.free)} free of {size(d.total)}{low(d) && ". This is low, and saving fails when it runs out."}</small></div></li>;
  return (
    <>
      <Group title="Server"><Problem text={failed} />
        <ul className="lines">
          <li><div><strong>Version</strong><small>Branchmark {status.version}, running since {ago(status.started).toLowerCase()}</small></div></li>
          <li><div><strong>Last backup</strong><small className={backup && !backup.complete ? "error" : ""}>{backup ? `${ago(backup.made)}${backup.complete ? "" : ". It does not hold every vault"}` : "None yet. Only a backup holds accounts, sharing and tokens"}</small></div></li>
          {space(sameDisk ? "Disk space" : "Disk space for notes", disk.vaults)}{!sameDisk && space("Disk space for accounts and search", disk.state)}
          <li><div><strong>Users</strong><small>{count(status.users, "active user")}{site.provider ? `. ${site.provider} is set up for signing in` : ""}</small></div></li>
        </ul>
      </Group>
      {status.nightly && <NightlyBackups key={JSON.stringify([status.nightly.on, status.nightly.at, status.nightly.keep])} nightly={status.nightly} say={say} reload={load} />}
      <Group title="Vaults">
        <ul className="lines">{status.vaults.map((v) => <li key={v.id}><Icon name="folder" /><div><strong>{v.name ?? `A vault of ${v.ownerName}`}</strong>
          <small className={v.problem ? "error" : ""}>{v.problem ?? (v.held ? `${count(v.held, "outside change")} waiting for a decision` : "Working, with nothing waiting")}</small>
          <small className={v.remote?.error ? "error" : ""}>{!v.remote ? "Not copied to a Git repository" : v.remote.error ? `Git copy: ${v.remote.error}` : v.remote.current ? `Git copy up to date` : "Git copy is being sent"}</small></div>
          {v.held > 0 && v.name !== null && <Link className="button" href={`/outside/${v.id}`}>Review</Link>}</li>)}</ul>
        <div className="buttons"><button type="button" className="button" onClick={() => void load()}>Check again</button></div>
      </Group>
    </>
  );
}
