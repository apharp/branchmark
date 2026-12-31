import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../../src/server/http/app.ts";
import type { ReadClient } from "../../src/server/auth/clients.ts";
import { Accounts } from "../../src/server/auth/accounts.ts";
import type { OidcConfig } from "../../src/server/config.ts";
import type { RemoteOptions } from "../../src/server/vault/remote.ts";
import { Vaults } from "../../src/server/vault/vaults.ts";

export const bytes = (s: string) => new TextEncoder().encode(s);

export function makeVault(files: Record<string, string> = { "Projects/Story Bible.md": "# Story\n" }) {
  const base = mkdtempSync(join(tmpdir(), "branchmark-"));
  const root = join(base, "vault");
  const state = join(base, "state");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", "-c", "core.quotePath=false", ...args], { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString();
  git("init", "-q", "-b", "main");
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  git("add", "-A");
  git("commit", "-qm", "baseline");
  return { base, root, state, git, write, disk: (path: string) => readFileSync(join(root, path), "utf8"),
    commits: () => Number(git("rev-list", "--count", "HEAD")) };
}

/** An empty installation: accounts plus a place for vaults. */
export function makeSite(remote: RemoteOptions = {}) {
  const base = mkdtempSync(join(tmpdir(), "branchmark-"));
  /** Where existing folders can be opened from. */
  const outside = join(base, "outside");
  mkdirSync(outside);
  const root = join(base, "vaults");
  const state = join(base, "state");
  const accounts = new Accounts(state);
  return { root, state, outside, accounts, vaults: new Vaults(accounts, root, state, [outside], remote) };
}

export const ORIGIN = "https://notes.example.com";
export const PASSWORD = "correct horse battery";

/** The whole server over an empty installation. Unexpected errors are collected, so tests can check there were none. */
export async function makeServer(limits?: { all: number; signIn: number }, setupCode: string | null = null, { oidc = null, remote, readClient, web = null }: { oidc?: OidcConfig | null; remote?: RemoteOptions; readClient?: ReadClient; web?: string | null } = {}) {
  const site = makeSite(remote);
  const errors: unknown[] = [];
  const app = await createApp({ origin: ORIGIN, hosts: ["notes.example.com", "127.0.0.1"], trustedProxies: [], oidc }, site.accounts, site.vaults,
    (_, error) => { errors.push(error); }, limits ?? { all: 100_000, signIn: 100_000 }, { setupCode, readClient, web });
  return { ...site, app, errors, close: async () => { await app.close(); await site.vaults.close(); site.accounts.close(); } };
}

/** Signs in like a browser. Returns its cookie and a way to call the web app's API. */
export async function signIn({ app }: Awaited<ReturnType<typeof makeServer>>, username: string, password = PASSWORD) {
  const headers = { host: "notes.example.com", origin: ORIGIN };
  const reply = await app.inject({ method: "POST", url: "/api/session", headers, payload: { username, password } });
  if (reply.statusCode !== 200) throw new Error(`${username} could not sign in: ${reply.body}`);
  const cookie = String(reply.headers["set-cookie"]).split(";")[0]!;
  const call = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: object) => {
    const result = await app.inject({ method, url: `/api${url}`, headers: { ...headers, cookie }, ...(body && { payload: body }) });
    return { status: result.statusCode, body: (result.body ? result.json() : null) as Record<string, any>, headers: result.headers };
  };
  return { cookie, call };
}
