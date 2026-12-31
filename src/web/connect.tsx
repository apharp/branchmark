import { useEffect, useState } from "react";
import type { Site } from "./app.tsx";
import { api, messageOf, vaultLabel } from "./api.ts";
import { navigate } from "./paths.ts";
import { DAYS, PowerChoice, powerOf, type Power } from "./power.tsx";
import { Form, Icon } from "./ui.tsx";

export const CONNECT = "/oauth/authorize";
const KEY = "branchmark:connect";
/** Remembers the request while the browser is away at the sign-in provider, which sends it back to the front page. */
export const keepRequest = () => { if (location.pathname === CONNECT) sessionStorage.setItem(KEY, JSON.stringify({ search: location.search, at: Date.now() })); };
/** Goes on with a request that was left for signing in, if there is one. */
export function resumeRequest() {
  const kept = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  if (!kept || location.pathname !== "/") return;
  const { search, at } = JSON.parse(kept) as { search: string; at: number };
  if (Date.now() - at < 15 * 60_000) history.replaceState(null, "", CONNECT + search);
}

interface App { name: string; host: string; returnsTo: string; /** Whether the app is on this device. */ local: boolean }

/** Asks whether an AI app may open a vault. The server checks everything again when the answer is sent. */
export function Connect({ site }: { site: Site }) {
  const [params] = useState(() => new URLSearchParams(location.search));
  const [app, setApp] = useState<App | null>(null);
  const [error, setError] = useState("");
  const [vaultId, setVaultId] = useState(() => (site.vaults.find((v) => v.id === localStorage.getItem("branchmark:vault")) ?? site.vaults[0])?.id ?? "");
  const [power, setPower] = useState<Power>("read");
  const [days, setDays] = useState(1);
  const [left, setLeft] = useState(false);
  const request = Object.fromEntries(params);
  const twice = [...params.keys()].length !== new Set(params.keys()).size;
  useEffect(() => {
    if (twice) return setError("This link is not valid. Start again in the app.");
    api<App>("POST", "/oauth/check", request).then(setApp, (e) => setError(messageOf(e)));
  }, []);
  const readOnly = site.vaults.find((v) => v.id === vaultId)?.access !== "edit";
  const leave = async (work: Promise<{ url: string }>) => { const { url } = await work; setLeft(true); location.assign(url); };

  if (error) return <main className="center"><h1>This app can’t be connected</h1><p role="alert">{error}</p><button type="button" className="button" onClick={() => navigate("/")}>Go to your notes</button></main>;
  if (!app) return <main className="center"><p className="muted" role="status">Checking who is asking…</p></main>;
  if (left) return <main className="center"><h1>Going back to {app.name}</h1><p>If nothing happens, return to the app. You can close this page.</p></main>;
  if (!site.vaults.length) return <main className="center"><h1>You have no vault yet</h1><p>Make one first, then start again in {app.name}.</p><button type="button" className="button primary" onClick={() => navigate("/new")}>Add a vault</button></main>;
  return (
    <main className="start">
      <div className="brand"><Icon name="logo" size={26} />Branchmark</div>
      <h1>Let {app.name} use your notes?</h1>
      <p>{app.local ? <>An app on this device is asking. It says it is <strong>{app.name}</strong> from <strong>{app.host}</strong>, but Branchmark cannot check that. Its answer goes to <strong>{app.returnsTo}</strong>.</> : <>It belongs to the site <strong>{app.host}</strong>, and the answer goes to <strong>{app.returnsTo}</strong>.</>} You are signed in as <strong>{site.user.username}</strong>.</p>
      <p className="notice">Only go on if you started this yourself{app.local && ", on this device, just now"}. What the app reads goes to the company that runs its AI.</p>
      <Form submit="Allow" cancel={() => void leave(api("POST", "/oauth/refuse", { request })).catch((e) => setError(messageOf(e)))}
        action={() => leave(api("POST", "/oauth/approve", { request, vaultId, ...powerOf(readOnly ? "read" : power), days: DAYS[days]![1] }))}>
        <label className="field"><span>Vault</span><select value={vaultId} onChange={(e) => setVaultId(e.target.value)}>{site.vaults.map((v) => <option key={v.id} value={v.id}>{vaultLabel(v)}</option>)}</select><small>It cannot see your other vaults.</small></label>
        <fieldset className="options"><legend>What may it do?</legend><PowerChoice value={power} readOnly={readOnly} onChange={setPower} /></fieldset>
        <label className="field"><span>Ends after</span><select value={days} onChange={(e) => setDays(Number(e.target.value))}>{DAYS.map(([label], i) => <option key={label} value={i}>{label}</option>)}</select><small>The app then has to ask again. You can end it at any time under Settings, AI access.</small></label>
      </Form>
    </main>
  );
}
