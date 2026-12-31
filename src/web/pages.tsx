import { useEffect, useState, type ReactNode } from "react";
import type { Site } from "./app.tsx";
import { api, messageOf, query, type VaultInfo } from "./api.ts";
import { folderUrl, navigate, noteUrl, parentOf } from "./paths.ts";
import { Dialog, Field, Form, Icon, ago, count } from "./ui.tsx";

const Page = ({ title, intro, children }: { title: string; intro: string; children: ReactNode }) => (
  <div className="scroll"><div className="page"><h1>{title}</h1><p className="muted">{intro}</p>{children}</div></div>
);

interface TrashItem { id: string; path: string; kind: "note" | "folder" | "file"; deletedAt: string; deletedBy: string; files: number }

export function TrashPage({ vault, canEdit, tick, say }: { vault: VaultInfo; canEdit: boolean; tick: number; say: (text: string) => void }) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = () => api<{ items: TrashItem[] }>("GET", `/vaults/${vault.id}/trash`).then((r) => setItems(r.items), (e) => setError(messageOf(e)));
  useEffect(() => { void load(); }, [vault.id, tick]);
  return (
    <Page title="Trash" intro="Items stay here until you restore them. Nothing is deleted for good.">
      {error && <p className="error" role="alert">{error}</p>}
      {items && !items.length && <div className="empty"><strong>The trash is empty</strong><span>Notes, folders and files you move to the trash appear here.</span></div>}
      <ul className="lines">{items?.map((item) => (
        <li key={item.id}><Icon name={item.kind} /><div><strong>{item.path.replace(/\.md$/i, "")}</strong><small>{item.kind === "folder" ? `${count(item.files, "file")}, deleted` : "Deleted"} {ago(item.deletedAt).toLowerCase()} by {item.deletedBy}</small></div>
          {canEdit && <button type="button" className="button" disabled={busy !== ""} onClick={async () => {
            setBusy(item.id); setError("");
            try { await api("POST", `/vaults/${vault.id}/trash/restore`, { id: item.id }); await load(); say(`Restored to ${item.path}.`); navigate(item.kind === "note" ? noteUrl(vault.id, item.path) : folderUrl(vault.id, item.kind === "folder" ? item.path : parentOf(item.path))); }
            catch (e) { setError(messageOf(e)); } finally { setBusy(""); }
          }}>{busy === item.id ? "Restoring…" : "Restore"}</button>}</li>
      ))}</ul>
    </Page>
  );
}

interface OutsideChange { change: "added" | "edited" | "deleted" | "renamed"; path: string; from: string | null; blob: string | null }
export interface Held extends OutsideChange { reason: "deleted" | "many" | "hidden" | "unsupported" }
const WHY = { deleted: "Files that disappeared", many: "Many changes at once", hidden: "Hidden files", unsupported: "Files replaced by links" };
const EXPLAIN = {
  deleted: "Another program deleted or moved these. Accept to record that, or put them back.",
  many: "More than 20 changed at the same time, which can mean a sync problem. Accept them if you expected this.",
  hidden: "These are tracked by Git but not shown in Branchmark.",
  unsupported: "Branchmark cannot record these. Fix them on disk with the program that made them.",
};

/** Changes other programs made that wait for a person. */
export function Outside({ vault, held, reload, say }: { vault: VaultInfo; held: Held[]; reload: () => void; say: (text: string) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setError("");
    try { await work(); say(done); } catch (e) { setError(messageOf(e)); } finally { setBusy(false); reload(); }
  };
  const accept = (list: Held[]) => run(() => api("POST", `/vaults/${vault.id}/outside/accept`, { changes: list.map(({ change, path, from, blob }) => ({ change, path, from, blob })) }), "Recorded in the history.");
  const undo = (list: Held[]) => run(async () => { for (const { path } of list) await api("POST", `/vaults/${vault.id}/outside/undo`, { path }); }, "Put back.");
  return (
    <Page title="Changes made outside Branchmark" intro="Ordinary edits by other programs are recorded on their own. These wait for you.">
      {error && <p className="error" role="alert">{error}</p>}
      {!held.length && <div className="empty"><strong>Nothing is waiting</strong><span>Everything on disk is recorded in the history.</span></div>}
      {(Object.keys(WHY) as Held["reason"][]).map((reason) => {
        const list = held.filter((h) => h.reason === reason);
        return list.length > 0 && (
          <section key={reason} className="group"><h2>{WHY[reason]}</h2><p className="muted">{EXPLAIN[reason]}</p>
            <ul className="lines">{list.slice(0, 200).map((h) => <li key={h.change + h.path}><div><strong>{h.path}</strong><small>{h.change === "renamed" ? `renamed from ${h.from}` : h.change}</small></div>
              {reason === "deleted" && <button type="button" className="button" disabled={busy} onClick={() => void undo([h])}>Put back</button>}
              {reason !== "unsupported" && list.length > 1 && <button type="button" className="button" disabled={busy} onClick={() => void accept([h])}>Accept</button>}</li>)}</ul>
            {list.length > 200 && <p className="muted">and {list.length - 200} more</p>}
            {reason !== "unsupported" && <div className="buttons">{reason === "deleted" && list.length > 1 && <button type="button" className="button" disabled={busy} onClick={() => void undo(list)}>Put all back</button>}
              <button type="button" className="button primary" disabled={busy} onClick={() => void accept(list)}>{list.length > 1 ? `Accept all ${list.length}` : "Accept"}</button></div>}
          </section>
        );
      })}
    </Page>
  );
}

interface Token { id: string; name: string; vaultId: string; access: "read" | "edit" }

export function Settings({ site, say, signOut }: { site: Site; say: (text: string) => void; signOut: () => void }) {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState("");
  const [removing, setRemoving] = useState<Token | null>(null);
  const [name, setName] = useState("");
  const [vaultId, setVaultId] = useState(site.vaults[0]!.id);
  const [access, setAccess] = useState<Token["access"]>("read");
  const [error, setError] = useState("");
  const load = () => api<{ tokens: Token[] }>("GET", "/tokens").then((r) => setTokens(r.tokens), (e) => setError(messageOf(e)));
  useEffect(() => { void load(); }, []);
  const readOnly = site.vaults.find((v) => v.id === vaultId)?.access !== "edit";
  return (
    <Page title="Settings" intro={`Signed in as ${site.user.username}.`}>
      <section className="group"><h2>Vaults</h2>
        <ul className="lines">{site.vaults.map((v) => <li key={v.id}><Icon name="folder" /><div><strong>{v.name}</strong><small>{v.access === "edit" ? "Read and edit" : "Read only"}</small></div><button type="button" className="button" onClick={() => navigate(folderUrl(v.id, ""))}>Open</button></li>)}</ul>
        <div className="buttons"><button type="button" className="button" onClick={() => navigate("/new")}>Add a vault</button></div>
      </section>
      <section className="group"><h2>AI access</h2>
        <p className="muted">An API token lets one AI app use one vault. Connect the app to <code>{location.origin}/mcp</code> and give it the token.</p>
        {error && <p className="error">{error}</p>}
        <ul className="lines">{tokens.map((t) => <li key={t.id}><div><strong>{t.name}</strong><small>{site.vaults.find((v) => v.id === t.vaultId)?.name ?? "A vault you can no longer open"}, {t.access === "edit" ? "can read and edit" : "can only read"}</small></div><button type="button" className="button" onClick={() => setRemoving(t)}>Revoke</button></li>)}</ul>
        <div className="buttons"><button type="button" className="button" onClick={() => { setName(""); setAccess("read"); setMade(""); setAdding(true); }}>New API token</button></div>
      </section>
      <section className="group"><h2>Account</h2><div className="buttons"><button type="button" className="button" onClick={signOut}>Sign out</button></div></section>

      {adding && <Dialog title="New API token" onClose={() => setAdding(false)}>
        {made ? <>
          <p>Copy it now. It is not shown again.</p>
          <code className="secret">{made}</code>
          <div className="buttons"><button type="button" className="button" onClick={() => setAdding(false)}>Done</button><button type="button" className="button primary" onClick={() => void navigator.clipboard.writeText(made).then(() => say("Token copied."))}>Copy</button></div>
        </> : <Form submit="Create token" cancel={() => setAdding(false)} disabled={!name.trim()} action={async () => {
          setMade((await api<{ token: string }>("POST", "/tokens", { vaultId, name, access: readOnly ? "read" : access })).token);
          await load();
        }}>
          <Field label="Which app is it for?" value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code" autoFocus required maxLength={100} hint="Its edits appear in the history under this name." />
          <label className="field"><span>Vault</span><select value={vaultId} onChange={(e) => setVaultId(e.target.value)}>{site.vaults.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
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
    </Page>
  );
}
