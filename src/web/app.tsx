import { useEffect, useState } from "react";
import { ApiError, api, messageOf, signedOut, type User, type VaultInfo } from "./api.ts";
import { folderUrl, navigate, parseRoute, usePathname } from "./paths.ts";
import { Connect, resumeRequest } from "./connect.tsx";
import { NewVault, Setup, SignIn } from "./start.tsx";
import { useMedia, useStored } from "./ui.tsx";
import { Workspace } from "./workspace.tsx";

export type Theme = "system" | "light" | "dark";
export interface Site { user: User; vaults: VaultInfo[]; /** The name of the provider people can also sign in with. */ provider: string | null; reload: () => Promise<void>; theme: Theme; setTheme: (theme: Theme) => void }

type State = { at: "loading" } | { at: "broken"; message: string } | { at: "setup"; code: boolean } | { at: "signed-out"; provider: string | null } | { at: "in"; user: User; vaults: VaultInfo[]; provider: string | null };

/** What happened at the provider, from the address it sent the browser back to. */
const RESULT: Record<string, string> = {
  expired: "That took too long, or was started in another browser. Try again.",
  cancelled: "Signing in was cancelled.",
  failed: "The sign-in service gave an answer that could not be checked. The server’s log says why.",
  unknown: "That account is not connected to anyone here. Sign in with your password, then connect it in Settings.",
  taken: "That account already belongs to another user here.",
  connected: "Connected. You can use it the next time you sign in.",
};
const result = RESULT[new URLSearchParams(location.search).get("sign-in") ?? ""] ?? "";
if (result) history.replaceState(null, "", location.pathname); // so it is said once
resumeRequest();

export function App() {
  const [notice, setNotice] = useState(result);
  const [state, setState] = useState<State>({ at: "loading" });
  const [theme, setTheme] = useStored<Theme>("theme", "system");
  const dark = useMedia("(prefers-color-scheme: dark)");
  const route = parseRoute(usePathname());
  useEffect(() => { document.documentElement.dataset.theme = theme === "system" ? (dark ? "dark" : "light") : theme; }, [theme, dark]);

  const load = async () => {
    let provider: string | null = null;
    try {
      const setup = await api<{ needed: boolean; code: boolean; provider: string | null }>("GET", "/setup");
      provider = setup.provider;
      if (setup.needed) return setState({ at: "setup", code: setup.code });
      const [{ user }, { vaults }] = await Promise.all([api<{ user: User }>("GET", "/session"), api<{ vaults: VaultInfo[] }>("GET", "/vaults")]);
      setState({ at: "in", user, vaults, provider });
    } catch (error) {
      if (error instanceof ApiError && error.code === "SIGNED_OUT") setState({ at: "signed-out", provider });
      else setState((now) => (now.at === "in" ? now : { at: "broken", message: messageOf(error) }));
    }
  };
  useEffect(() => {
    void load();
    const out = () => setState((now) => ({ at: "signed-out", provider: "provider" in now ? now.provider : null }));
    signedOut.addEventListener("signed-out", out);
    return () => signedOut.removeEventListener("signed-out", out);
  }, []);

  // Without a vault in the address, open the one used last.
  const vaults = state.at === "in" ? state.vaults : null;
  const wanted = "vault" in route ? route.vault : null;
  const vault = vaults?.find((v) => v.id === wanted);
  useEffect(() => {
    if (!vaults || vault || route.page === "new" || route.page === "connect") return;
    const last = vaults.find((v) => v.id === localStorage.getItem("branchmark:vault")) ?? vaults[0];
    navigate(last ? folderUrl(last.id, "") : "/new", { replace: true });
  }, [vaults, vault, route.page]);
  useEffect(() => { if (vault) localStorage.setItem("branchmark:vault", vault.id); }, [vault]);

  if (state.at === "loading") return null;
  if (state.at === "broken") return <main className="center"><h1>Branchmark can’t be reached</h1><p>{state.message}</p><button className="button primary" onClick={() => void load()}>Try again</button></main>;
  if (state.at === "setup") return <Setup code={state.code} done={load} />;
  if (state.at === "signed-out") return <SignIn done={async () => { setNotice(""); await load(); }} provider={state.provider} notice={notice} />;
  const site: Site = { user: state.user, vaults: state.vaults, provider: state.provider, reload: load, theme, setTheme };
  if (route.page === "connect") return <Connect site={site} />;
  if (route.page === "new") return <NewVault site={site} />;
  return vault ? <Workspace key={vault.id} site={site} vault={vault} route={route} notice={notice} noticed={() => setNotice("")} /> : null;
}
