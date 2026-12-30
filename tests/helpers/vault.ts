import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
  const root = join(base, "vaults");
  const state = join(base, "state");
  const accounts = new Accounts(state);
  return { root, state, accounts, vaults: new Vaults(accounts, root, state) };
}
