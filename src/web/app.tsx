import { useEffect, useState } from "react";
import { ApiError, api, messageOf, signedOut, type User, type VaultInfo } from "./api.ts";
import { folderUrl, navigate, parseRoute, usePathname } from "./paths.ts";
import { NewVault, Setup, SignIn } from "./start.tsx";
import { useMedia, useStored } from "./ui.tsx";
import { Workspace } from "./workspace.tsx";

export type Theme = "system" | "light" | "dark";
export interface Site { user: User; vaults: VaultInfo[]; reload: () => Promise<void>; theme: Theme; setTheme: (theme: Theme) => void }

type State = { at: "loading" } | { at: "broken"; message: string } | { at: "setup"; code: boolean } | { at: "signed-out" } | { at: "in"; user: User; vaults: VaultInfo[] };

export function App() {
  const [state, setState] = useState<State>({ at: "loading" });
  const [theme, setTheme] = useStored<Theme>("theme", "system");
  const dark = useMedia("(prefers-color-scheme: dark)");
  const route = parseRoute(usePathname());
  useEffect(() => { document.documentElement.dataset.theme = theme === "system" ? (dark ? "dark" : "light") : theme; }, [theme, dark]);

  const load = async () => {
    try {
      const setup = await api<{ needed: boolean; code: boolean }>("GET", "/setup");
      if (setup.needed) return setState({ at: "setup", code: setup.code });
      const [{ user }, { vaults }] = await Promise.all([api<{ user: User }>("GET", "/session"), api<{ vaults: VaultInfo[] }>("GET", "/vaults")]);
      setState({ at: "in", user, vaults });
    } catch (error) {
      if (error instanceof ApiError && error.code === "SIGNED_OUT") setState({ at: "signed-out" });
      else setState((now) => (now.at === "in" ? now : { at: "broken", message: messageOf(error) }));
    }
  };
  useEffect(() => {
    void load();
    const out = () => setState({ at: "signed-out" });
    signedOut.addEventListener("signed-out", out);
    return () => signedOut.removeEventListener("signed-out", out);
  }, []);

  // Without a vault in the address, open the one used last.
  const vaults = state.at === "in" ? state.vaults : null;
  const wanted = "vault" in route ? route.vault : null;
  const vault = vaults?.find((v) => v.id === wanted);
  useEffect(() => {
    if (!vaults || vault || route.page === "new") return;
    const last = vaults.find((v) => v.id === localStorage.getItem("branchmark:vault")) ?? vaults[0];
    navigate(last ? folderUrl(last.id, "") : "/new", { replace: true });
  }, [vaults, vault, route.page]);
  useEffect(() => { if (vault) localStorage.setItem("branchmark:vault", vault.id); }, [vault]);

  if (state.at === "loading") return null;
  if (state.at === "broken") return <main className="center"><h1>Branchmark can’t be reached</h1><p>{state.message}</p><button className="button primary" onClick={() => void load()}>Try again</button></main>;
  if (state.at === "setup") return <Setup code={state.code} done={load} />;
  if (state.at === "signed-out") return <SignIn done={load} />;
  const site: Site = { user: state.user, vaults: state.vaults, reload: load, theme, setTheme };
  if (route.page === "new") return <NewVault site={site} />;
  return vault ? <Workspace key={vault.id} site={site} vault={vault} route={route} /> : null;
}
