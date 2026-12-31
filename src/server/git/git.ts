import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { devNull } from "node:os";
import { join } from "node:path";
import { VaultError } from "../errors.ts";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MIN_GIT = [2, 41] as const; // first version with --attr-source

/** Repository settings that cannot make Git run a program or change bytes. */
const SAFE_CONFIG =
  /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|autocrlf|eol|safecrlf)|user\.(name|email)|init\.defaultbranch|gc\.auto|remote\..+\.(url|fetch)|branch\..+\.(remote|merge))$/;

export interface RunOptions { input?: Uint8Array | string; env?: Record<string, string>; okCodes?: number[]; signal?: AbortSignal }

/** A tracked file. Mode 160000 is a nested repository, not a file. */
export interface GitFile { path: string; mode: string; blob: string }

export class Git {
  readonly root: string;
  constructor(root: string) { this.root = root; }

  /** Fixed arguments, no shell, no inherited Git environment, no hooks, no attributes. */
  async raw(args: string[], { input, env = {}, okCodes = [0], signal }: RunOptions = {}) {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const child = spawn("git", [
      `--attr-source=${EMPTY_TREE}`,
      "--literal-pathspecs", // note names may contain * or [
      "-c", `safe.directory=${this.root}`,
      "-c", `core.hooksPath=${devNull}`,
      "-c", "core.fsmonitor=false",
      "-c", "core.autocrlf=false",
      "-c", "core.fsync=objects,reference", // loose objects are not flushed by default
      "-c", "gc.auto=0",
      "-c", "maintenance.auto=false",
      "-c", "commit.gpgSign=false",
      ...args,
    ], {
      cwd: this.root, ...(signal && { signal }),
      env: { ...inherited, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull,
        GIT_TERMINAL_PROMPT: "0", GIT_DIR: join(this.root, ".git"), GIT_WORK_TREE: this.root, ...env },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.stdin.on("error", () => {}); // reported through the exit code
    child.stdin.end(input);
    const code = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (c) => resolve(c ?? -1));
    });
    if (!okCodes.includes(code)) {
      const verb = args.find((a) => !a.startsWith("-")) ?? "git";
      throw new Error(`git ${verb} failed (${code}): ${Buffer.concat(err).toString().trim()}`);
    }
    return { code, stdout: Buffer.concat(out) };
  }

  async text(args: string[], options?: RunOptions) {
    return (await this.raw(args, options)).stdout.toString().trim();
  }

  /** Starts a repository with one empty commit, because every save needs a parent. */
  async init() {
    await this.raw(["init", "--quiet", "--template=", "--initial-branch=main"]);
    const tree = await this.text(["mktree"], { input: "" });
    const who = { GIT_AUTHOR_NAME: "Branchmark", GIT_AUTHOR_EMAIL: "app@branchmark.invalid",
      GIT_COMMITTER_NAME: "Branchmark", GIT_COMMITTER_EMAIL: "app@branchmark.invalid" };
    const commit = await this.text(["commit-tree", tree], { env: who, input: "system: create vault\n" });
    await this.raw(["update-ref", "refs/heads/main", commit]);
  }

  /** Refuses repositories whose own settings could run programs. Run on adoption and at every startup. */
  async assertSafe() {
    const version = (await this.text(["version"])).match(/(\d+)\.(\d+)/);
    const [major, minor] = [Number(version?.[1]), Number(version?.[2])];
    if (!(major > MIN_GIT[0] || (major === MIN_GIT[0] && minor >= MIN_GIT[1])))
      throw new VaultError("REPO_UNSAFE", `Git ${MIN_GIT.join(".")} or newer is required.`);
    const dir = await lstat(join(this.root, ".git")).catch(() => null);
    if (!dir?.isDirectory()) throw new VaultError("REPO_UNSAFE", "The vault needs its own .git directory.");
    const keys = (await this.raw(["config", "--local", "--no-includes", "--list", "--name-only", "-z"])).stdout
      .toString().split("\0").filter(Boolean);
    const unsafe = [...new Set(keys.filter((k) => !SAFE_CONFIG.test(k)))];
    if (unsafe.length) throw new VaultError("REPO_UNSAFE", "The repository has settings Branchmark does not allow.", { keys: unsafe });
    // info/attributes is still read when --attr-source is set.
    const attributes = await readFile(join(this.root, ".git/info/attributes"), "utf8").catch(() => "");
    if (attributes.split("\n").some((l) => l.trim() && !l.trim().startsWith("#")))
      throw new VaultError("REPO_UNSAFE", "The repository has private attributes Branchmark does not allow.");
  }

  /** Blob id of a path in a commit, or null when it is not tracked there. */
  async blobAt(commit: string, path: string): Promise<string | null> {
    const { code, stdout } = await this.raw(["rev-parse", "--verify", "--quiet", `${commit}:${path}`], { okCodes: [0, 1] });
    return code === 0 ? stdout.toString().trim() : null;
  }

  /** Tracked files at a path, below it, or everywhere. */
  async files(commit: string, path?: string): Promise<GitFile[]> {
    const { stdout } = await this.raw(["ls-tree", "-r", "-z", "--full-tree", commit, ...(path === undefined ? [] : ["--", path])]);
    return stdout.toString().split("\0").filter(Boolean).map((line) => {
      const tab = line.indexOf("\t");
      const [mode, , blob] = line.slice(0, tab).split(" ") as [string, string, string];
      return { path: line.slice(tab + 1), mode, blob };
    });
  }

  /** Reads many blobs with one process per batch. */
  async *blobs(ids: string[]): AsyncGenerator<Buffer> {
    for (let i = 0; i < ids.length; i += 200) {
      const batch = ids.slice(i, i + 200);
      const { stdout } = await this.raw(["cat-file", "--batch"], { input: batch.join("\n") + "\n" });
      let at = 0;
      for (const id of batch) {
        const end = stdout.indexOf(10, at);
        const [found, type, size] = stdout.subarray(at, end).toString().split(" ");
        if (found !== id || type !== "blob") throw new Error("git cat-file returned an unexpected object");
        yield stdout.subarray(end + 1, end + 1 + Number(size));
        at = end + 2 + Number(size);
      }
    }
  }

  async isAncestor(commit: string, of: string) {
    return (await this.raw(["merge-base", "--is-ancestor", commit, of], { okCodes: [0, 1] })).code === 0;
  }
}

/** The id Git gives these exact bytes, computed without Git. */
export const blobId = (bytes: Uint8Array) =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
