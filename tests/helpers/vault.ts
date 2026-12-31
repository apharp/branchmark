import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../../src/server/http/app.ts";
import { Accounts } from "../../src/server/auth/accounts.ts";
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
export function makeSite() {
  const base = mkdtempSync(join(tmpdir(), "branchmark-"));
  /** Where existing folders can be opened from. */
  const outside = join(base, "outside");
  mkdirSync(outside);
  const root = join(base, "vaults");
  const state = join(base, "state");
  const accounts = new Accounts(state);
  return { root, state, outside, accounts, vaults: new Vaults(accounts, root, state, [outside]) };
}

export const ORIGIN = "https://notes.example.com";
export const PASSWORD = "correct horse battery";

/** The whole server over an empty installation. Unexpected errors are collected, so tests can check there were none. */
export async function makeServer(limits?: { all: number; signIn: number }, setupCode: string | null = null) {
  const site = makeSite();
  const errors: unknown[] = [];
  const app = await createApp({ origin: ORIGIN, hosts: ["notes.example.com", "127.0.0.1"], trustedProxies: [] }, site.accounts, site.vaults,
    (_, error) => { errors.push(error); }, limits ?? { all: 100_000, signIn: 100_000 }, { setupCode });
  return { ...site, app, errors, close: async () => { await app.close(); await site.vaults.close(); site.accounts.close(); } };
}
