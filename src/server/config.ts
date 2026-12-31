import { resolve, sep } from "node:path";

export interface Config {
  vaults: string; state: string; host: string; port: number;
  /** Where browsers open the app, without a path. */
  origin: string;
  /** Host names the server answers to. */
  hosts: string[];
  /** Proxies whose forwarding headers are believed. */
  trustedProxies: string[];
  /** Folders whose subfolders an administrator may open as vaults. */
  openFrom: string[];
  /** Where nightly backups go, if anywhere. */
  backups: string | null;
  /** Whether only this computer can reach the app, so the first visitor may set it up without a code. */
  local: boolean;
  /** Another way to sign in, such as Pocket ID, if one is set up. */
  oidc: OidcConfig | null;
}

export interface OidcConfig { issuer: URL; clientId: string; /** Null for a public client, which has none. */ clientSecret: string | null; /** What people see on the button. */ name: string }

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/** Reads the settings, and refuses to start on anything missing or unsafe. */
export function readConfig(env: Record<string, string | undefined>): Config {
  const need = (name: string) => { const value = env[name]?.trim(); if (!value) throw new Error(`Set ${name}.`); return value; };
  const list = (name: string) => (env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const [vaults, state] = [resolve(need("VAULT_ROOT")), resolve(need("STATE_ROOT"))];
  const inside = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
  if (inside(vaults, state) || inside(state, vaults)) throw new Error("VAULT_ROOT and STATE_ROOT must be separate folders.");
  const base = need("BASE_URL");
  const url = URL.canParse(base) ? new URL(base) : null;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw new Error("BASE_URL must look like https://notes.example.com, with no path.");
  if (url.protocol === "http:" && !LOOPBACK.includes(url.hostname))
    throw new Error("BASE_URL must use https, except on localhost. Otherwise passwords and tokens cross the network unprotected.");
  const port = Number(env.PORT?.trim() || 8080);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("PORT must be a port number.");
  const [issuer, clientId] = [env.OIDC_ISSUER?.trim(), env.OIDC_CLIENT_ID?.trim()];
  if (!issuer !== !clientId) throw new Error("Set both OIDC_ISSUER and OIDC_CLIENT_ID, or neither.");
  const provider = issuer && URL.canParse(issuer) ? new URL(issuer) : null;
  if (issuer && (!provider || !(provider.protocol === "https:" || (provider.protocol === "http:" && LOOPBACK.includes(provider.hostname))) || provider.search || provider.hash || provider.username || provider.password))
    throw new Error("OIDC_ISSUER must look like https://id.example.com.");
  const oidc = provider && clientId ? { issuer: provider, clientId, clientSecret: env.OIDC_CLIENT_SECRET?.trim() || null, name: env.OIDC_NAME?.trim() || "single sign-on" } : null;
  return { oidc, vaults, state, host: env.HOST?.trim() || "127.0.0.1", port, origin: url.origin,
    hosts: [url.hostname, ...list("ALLOWED_HOSTS")], trustedProxies: list("TRUSTED_PROXIES"),
    backups: env.BACKUP_TO?.trim() ? resolve(env.BACKUP_TO.trim()) : null,
    openFrom: list("OPEN_FROM").map((p) => resolve(p)), local: LOOPBACK.includes(url.hostname) };
}
