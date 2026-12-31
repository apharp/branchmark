import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Accounts, RemoteInfo } from "../auth/accounts.ts";
import { VaultError } from "../errors.ts";
import type { Git } from "../git/git.ts";

const run = promisify(execFile);
const CHECK_MS = 30_000;
const PUSH_MS = 30 * 60_000;
/** After a failure, tries wait longer and longer, up to this. */
const MAX_WAIT_MS = 60 * 60_000;

export interface RemoteStatus extends Partial<RemoteInfo> {
  on: boolean;
  /** The public half of this vault's key, to add to the repository. Null until one is made. */
  publicKey: string | null;
  /** How the other server identified itself, so a person can compare it. */
  hostKeys: string[];
  /** Whether everything saved so far has arrived. */
  current: boolean;
}
export interface RemoteOptions { /** The program that connects. Tests replace it. */ ssh?: string; fetch?: typeof fetch }

/** `git@host:path`, `ssh://user@host:port/path`, or a repository's web address, which is turned into the first form. */
export function parseRemote(text: string): { url: string; host: string; path: string } {
  const given = text.trim();
  const bad = () => new VaultError("INVALID_INPUT", "Use the repository's SSH address, such as git@github.com:you/notes.git.");
  if (/^https:\/\//i.test(given)) {
    const web = URL.canParse(given) ? new URL(given) : null;
    if (!web || web.username || web.password) throw new VaultError("INVALID_INPUT", "Do not put a password or token in the address. Use the SSH address, such as git@github.com:you/notes.git.");
    if (web.port || web.search || web.hash) throw bad();
    return parseRemote(`git@${web.hostname}:${web.pathname.replace(/^\/|\/$/g, "").replace(/(\.git)?$/, ".git")}`);
  }
  // Strict, because this text reaches the command line of ssh and of the other server.
  const [, user, host, port, path] = /^ssh:\/\/([a-z0-9_][\w.-]*)@([a-z0-9][a-z0-9.-]*)(?::(\d{1,5}))?\/([\w~.][\w./~+-]*)$/i.exec(given) ?? [];
  if (user && host && path) return { url: `ssh://${user}@${host}${port ? `:${port}` : ""}/${path}`, host, path };
  const short = /^([a-z0-9_][\w.-]*)@([a-z0-9][a-z0-9.-]*):([\w~./][\w./~+-]*)$/i.exec(given);
  if (!short) throw bad();
  return { url: given, host: short[2]!, path: short[3]!.replace(/^\/+/, "") };
}

/** Says what a failure means for the person. Null when it is not a known one. */
function explain(text: string): string | null {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(text)) return "The other server is not the one this vault was connected to: its identity changed. Nothing was sent. If you expected that, turn the copy off and set it up again.";
  if (/marked as read.only|write access|not allowed to push|protected branch|pre-receive hook declined/i.test(text)) return "The repository does not accept changes with this key. Allow write access for it.";
  if (/Permission denied|publickey|Repository not found|does not appear to be a git repository|could not be found/i.test(text)) return "The other server does not know this key, or there is no such repository. Check the address, and that the key was added to that repository.";
  if (/resolve host|Connection refused|timed out|unreachable|No route|Connection closed|Connection reset|ETIMEDOUT/i.test(text)) return "The other server cannot be reached.";
  if (/non-fast-forward|fetch first|\[rejected\]/i.test(text)) return "The repository has changes that are not in this vault, so nothing was sent. Branchmark never overwrites them. Use an empty repository.";
  if (/larger than|file size limit|exceeds .*limit/i.test(text)) return "The other server refused a file because it is too large.";
  return null;
}

/**
 * Sends each vault's history to a private repository elsewhere, over SSH with a key of its own.
 * It only ever adds: it never forces, deletes, or brings anything back from there.
 */
export class Remotes {
  #accounts: Accounts;
  #state: string;
  #ssh: string;
  #fetch: typeof fetch;
  #stop = new AbortController();
  #busy = new Map<string, Promise<void>>();
  /** Failures in a row, and when to try again. */
  #failed = new Map<string, { times: number; next: number }>();

  constructor(accounts: Accounts, state: string, { ssh = "ssh", fetch: get = fetch }: RemoteOptions = {}) {
    this.#accounts = accounts;
    this.#state = state;
    this.#ssh = ssh;
    this.#fetch = get;
  }

  #folder(id: string) { return join(this.#state, "vaults", id, "remote"); }

  async status(id: string, git: Git): Promise<RemoteStatus> {
    const about = this.#accounts.remote(id);
    const publicKey = await readFile(join(this.#folder(id), "key.pub"), "utf8").then((t) => t.trim(), () => null);
    const hostKeys = about ? await this.#hostKeys(id) : [];
    return { on: about !== null, publicKey, hostKeys, current: about?.pushed != null && about.pushed === (await head(git)).commit, ...about };
  }

  /** Makes this vault's key, unless it has one. The private half never leaves the server, not even in a backup. */
  async makeKey(id: string): Promise<string> {
    const folder = this.#folder(id);
    const key = join(folder, "key");
    if (!existsSync(key)) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await rm(join(folder, "new"), { force: true });
      await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "branchmark", "-f", join(folder, "new")], { env: { ...process.env, ...await this.#env() } });
      await rename(join(folder, "new.pub"), join(folder, "key.pub"));
      await rename(join(folder, "new"), key);
    }
    return (await readFile(join(folder, "key.pub"), "utf8")).trim();
  }

  /** Checks that a repository is private, empty or this vault's own, and accepts this key. No note is sent before that. */
  async turnOn(id: string, git: Git, address: string): Promise<void> {
    const { url, host, path } = parseRemote(address);
    if (!existsSync(join(this.#folder(id), "key"))) throw new VaultError("PRECONDITION_FAILED", "Make a key first, and add it to the repository.");
    if (this.#accounts.remote(id)) throw new VaultError("PRECONDITION_FAILED", "This vault already has a copy. Turn that off first.");
    if (await this.#isPublic(host, path)) throw new VaultError("PRECONDITION_FAILED", "Anyone can read that repository. Make it private first. Every note and every old version would be sent there.");
    await rm(join(this.#folder(id), "known_hosts"), { force: true });
    const { commit, branch } = await head(git);
    try {
      const refs = (await this.#git(id, git, ["ls-remote", url], 60_000)).split("\n").filter(Boolean).map((l) => l.split("\t") as [string, string]);
      for (const [there, ref] of refs) {
        if (ref === "HEAD") continue;
        if (ref !== branch || !(await isOurs(git, there, commit)))
          throw new VaultError("PRECONDITION_FAILED", "That repository already has something else in it. Use an empty one, without a README.");
      }
      await this.#git(id, git, ["push", "--dry-run", "--no-recurse-submodules", url, `${commit}:${branch}`], 60_000);
    } catch (error) { throw this.#known(error); }
    this.#failed.delete(id);
    this.#accounts.setRemote(id, url);
  }

  /** Stops sending and forgets the key. What was sent stays there. */
  async turnOff(id: string) {
    this.#accounts.dropRemote(id);
    this.#failed.delete(id);
    await this.#busy.get(id)?.catch(() => {});
    await rm(this.#folder(id), { recursive: true, force: true });
  }

  /** Sends what is new. A second request while one runs waits for that one. */
  push(id: string, git: Git): Promise<void> {
    const running = this.#busy.get(id);
    if (running) return running;
    const work = this.#push(id, git).finally(() => this.#busy.delete(id));
    this.#busy.set(id, work);
    return work;
  }

  async #push(id: string, git: Git) {
    const remote = this.#accounts.remote(id);
    if (!remote) return;
    try {
      if (!existsSync(join(this.#folder(id), "key"))) throw new VaultError("PRECONDITION_FAILED", "The key for this copy is missing, which is normal after restoring a backup. Turn the copy off and set it up again.");
      const { commit, branch } = await head(git);
      if (commit !== remote.pushed || remote.error) await this.#git(id, git, ["push", "--no-recurse-submodules", remote.url, `${commit}:${branch}`], PUSH_MS);
      this.#failed.delete(id);
      this.#accounts.remoteSent(id, { pushed: commit });
    } catch (error) {
      if (this.#stop.signal.aborted) return;
      const known = this.#known(error);
      const times = (this.#failed.get(id)?.times ?? 0) + 1;
      this.#failed.set(id, { times, next: Date.now() + Math.min(60_000 * 2 ** (times - 1), MAX_WAIT_MS) });
      this.#accounts.remoteSent(id, { error: known.message });
      throw known;
    }
  }

  /** Sends new commits every half minute. Saving never waits for this. Returns a function that stops it. */
  watch(vaults: () => Promise<{ id: string; git: Git }[]>, report: (vaultId: string, error: unknown) => void, everyMs = CHECK_MS) {
    let timer: NodeJS.Timeout | undefined;
    const pass = async () => {
      const all = await vaults().catch(() => []);
      await Promise.all(all.map(async ({ id, git }) => {
        try {
          const remote = this.#accounts.remote(id);
          if (!remote || this.#busy.has(id) || (this.#failed.get(id)?.next ?? 0) > Date.now()) return;
          if (!remote.error && remote.pushed === (await head(git)).commit) return;
          await this.push(id, git);
        } catch (error) { if ((this.#failed.get(id)?.times ?? 1) === 1) report(id, error); } // later failures are on the status page
      }));
      if (!this.#stop.signal.aborted) timer = setTimeout(pass, everyMs);
    };
    timer = setTimeout(pass, everyMs);
    return () => clearTimeout(timer);
  }

  /** Ends anything that is being sent. The next start sends it again. */
  async close() {
    this.#stop.abort();
    await Promise.allSettled(this.#busy.values());
  }

  #known(error: unknown): VaultError {
    if (error instanceof VaultError) return error;
    const text = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.name === "TimeoutError") return new VaultError("PRECONDITION_FAILED", "The other server took too long.");
    return new VaultError("PRECONDITION_FAILED", explain(text) ?? "The copy could not be sent. The server's log says why.", { cause: text });
  }

  async #git(id: string, git: Git, args: string[], limit: number): Promise<string> {
    const folder = this.#folder(id);
    const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
    const options = ["IdentitiesOnly=yes", "IdentityAgent=none", "BatchMode=yes", "ForwardAgent=no", "ConnectTimeout=15", "ServerAliveInterval=15",
      // The first connection remembers the other server. After that, only that same one is accepted.
      "StrictHostKeyChecking=accept-new", "GlobalKnownHostsFile=/dev/null", `UserKnownHostsFile="${join(folder, "known_hosts")}"`];
    const command = [quote(this.#ssh), "-F", "/dev/null", "-i", quote(join(folder, "key")), ...options.flatMap((o) => ["-o", quote(o)])].join(" ");
    const signal = AbortSignal.any([this.#stop.signal, AbortSignal.timeout(limit)]);
    try {
      return await git.text(args, { env: { ...await this.#env(), GIT_ALLOW_PROTOCOL: "ssh", GIT_SSH_COMMAND: command, GIT_SSH_VARIANT: "ssh" }, signal });
    } catch (error) { throw signal.aborted ? signal.reason : error; }
  }

  /** SSH refuses to run as a user the system has no name for, which is common in a container. This lends it one. */
  async #env(): Promise<Record<string, string>> {
    try { userInfo(); return {}; } catch { /* no name */ }
    const [passwd, group] = [join(tmpdir(), "branchmark-passwd"), join(tmpdir(), "branchmark-group")];
    await writeFile(passwd, `branchmark:x:${process.getuid!()}:${process.getgid!()}::/tmp:/bin/false\n`);
    await writeFile(group, `branchmark:x:${process.getgid!()}:\n`);
    return { LD_PRELOAD: "libnss_wrapper.so", NSS_WRAPPER_PASSWD: passwd, NSS_WRAPPER_GROUP: group };
  }

  async #hostKeys(id: string): Promise<string[]> {
    const file = join(this.#folder(id), "known_hosts");
    if (!existsSync(file)) return [];
    const { stdout } = await run("ssh-keygen", ["-l", "-f", file], { env: { ...process.env, ...await this.#env() } }).catch(() => ({ stdout: "" }));
    return stdout.split("\n").flatMap((line) => line.match(/SHA256:\S+/)?.[0] ?? []);
  }

  /** Whether the repository's web address lets a stranger read it. False when that cannot be told. */
  async #isPublic(host: string, path: string): Promise<boolean> {
    try {
      const reply = await this.#fetch(`https://${host}/${path.replace(/(\.git)?\/?$/, ".git")}/info/refs?service=git-upload-pack`, { signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "git/2" } });
      await reply.body?.cancel();
      return reply.ok && (reply.headers.get("content-type") ?? "").startsWith("application/x-git-upload-pack");
    } catch { return false; }
  }
}

async function head(git: Git) {
  return { branch: await git.text(["symbolic-ref", "HEAD"]), commit: await git.text(["rev-parse", "--verify", "HEAD^{commit}"]) };
}

/** Whether a commit elsewhere is an earlier version of this vault, as when a copy is set up again. */
async function isOurs(git: Git, there: string, commit: string) {
  if (!/^[0-9a-f]{40}$/.test(there)) return false;
  const known = (await git.raw(["cat-file", "-e", `${there}^{commit}`], { okCodes: [0, 1, 128] })).code === 0;
  return known && git.isAncestor(there, commit);
}
