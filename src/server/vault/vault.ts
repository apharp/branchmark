import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { VaultError } from "../errors.ts";
import { Git, blobId } from "../git/git.ts";
import { resolveNotePath } from "./paths.ts";

export interface Actor {
  kind: "web" | "mcp" | "system";
  name: string;
  /** Permanent user id, so history still identifies people after a username changes. */
  userId?: string;
}
export interface SaveRequest {
  path: string;
  /** Revision last read by the caller, or null to create a new note. */
  expected: string | null;
  bytes: Uint8Array;
  actor: Actor;
  requestId?: string;
}
export interface SaveResult { changed: boolean; revision: string; commit: string }

/** Named points where a crash is simulated in tests. */
export const STEPS = ["objects", "journal", "temp", "swap", "ref", "index"] as const;
export type Step = (typeof STEPS)[number];

interface JournalEntry {
  id: string; path: string; branch: string; parent: string; commit: string; blob: string;
  oldRevision: string | null; newRevision: string; temp: string;
}

export const revisionOf = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const readOrNull = (file: string) =>
  readFile(file).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });

async function flushDir(dir: string) {
  const handle = await open(dir, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

async function writeDurably(file: string, data: Uint8Array | string, mode = 0o644) {
  const handle = await open(file, "wx", mode);
  try {
    await handle.writeFile(data);
    await handle.chmod(mode);
    await handle.sync();
  } finally { await handle.close(); }
}

/** One instance per vault. Every change goes through save(), one at a time. */
export class Vault {
  readonly root: string;
  readonly git: Git;
  #pending: string;
  #work: string;
  #tail: Promise<unknown> = Promise.resolve();
  #onStep: (step: Step) => void | Promise<void>;

  private constructor(root: string, state: string, onStep: (step: Step) => void | Promise<void>) {
    this.root = root;
    this.git = new Git(root);
    this.#pending = join(state, "pending");
    this.#work = join(state, "work");
    this.#onStep = onStep;
  }

  static async open(root: string, state: string, onStep: (step: Step) => void | Promise<void> = () => {}) {
    const vault = new Vault(root, state, onStep);
    await vault.git.assertSafe();
    await rm(vault.#work, { recursive: true, force: true }); // private Git indexes only
    await mkdir(vault.#pending, { recursive: true });
    await mkdir(vault.#work, { recursive: true });
    await vault.#recover();
    return vault;
  }

  async read(path: string) {
    const bytes = await readOrNull(await resolveNotePath(this.root, path));
    if (!bytes) throw new VaultError("NOT_FOUND", "There is no note at that path.");
    return { bytes, revision: revisionOf(bytes) };
  }

  save(request: SaveRequest): Promise<SaveResult> {
    const run = this.#tail.then(() => this.#save(request));
    this.#tail = run.catch(() => {});
    return run;
  }

  async #save({ path, expected, bytes, actor, requestId = randomUUID() }: SaveRequest): Promise<SaveResult> {
    await this.#recover();
    const file = await resolveNotePath(this.root, path);
    const before = await readOrNull(file);
    const oldRevision = before && revisionOf(before);
    this.#assertExpected(expected, oldRevision);

    const branch = await this.git.text(["symbolic-ref", "HEAD"]);
    const parent = await this.git.text(["rev-parse", "--verify", "HEAD^{commit}"]);
    const newRevision = revisionOf(bytes);
    if (oldRevision === newRevision) return { changed: false, revision: newRevision, commit: parent };
    if ((await this.git.blobAt(parent, path)) !== (before && blobId(before)))
      throw new VaultError("REPO_DIRTY", "This note was changed outside Branchmark. Review and checkpoint it first.");

    // Everything Git needs is stored before the note is touched.
    const verb = expected === null ? "create" : "edit";
    const { blob, commit } = await this.#buildCommit(parent, path, bytes, actor, verb, requestId);
    await this.#onStep("objects");

    const id = randomUUID();
    const entry: JournalEntry = {
      id, path, branch, parent, commit, blob, oldRevision, newRevision, temp: `.branchmark-${id}.tmp`,
    };
    await mkdir(dirname(file), { recursive: true });
    await this.#writeJournal(entry);
    await this.#onStep("journal");

    const temp = join(dirname(file), entry.temp);
    let swapped = false;
    try {
      const mode = before ? (await stat(file)).mode & 0o777 : 0o644;
      await writeDurably(temp, bytes, mode);
      await this.#onStep("temp");
      const now = await readOrNull(file);
      this.#assertExpected(expected, now && revisionOf(now));
      if (before) {
        await rename(temp, file);
        swapped = true;
      } else {
        await link(temp, file).catch((e: NodeJS.ErrnoException) => {
          if (e.code === "EEXIST") throw new VaultError("ALREADY_EXISTS", "A note already exists at that path.");
          throw e;
        });
        swapped = true;
        await rm(temp);
      }
    } catch (error) {
      if (!swapped) await this.#close(entry); // the note was never touched, so cancel
      throw error;
    }
    await flushDir(dirname(file));
    await this.#onStep("swap");

    try {
      await this.#finish(entry);
    } catch (cause) {
      throw new VaultError("COMMIT_PENDING", "The note is saved, but its commit is still pending.", { revision: newRevision, cause: String(cause) });
    }
    return { changed: true, revision: newRevision, commit };
  }

  #assertExpected(expected: string | null, actual: string | null) {
    if (expected === actual) return;
    if (expected === null) throw new VaultError("ALREADY_EXISTS", "A note already exists at that path.");
    if (actual === null) throw new VaultError("NOT_FOUND", "There is no note at that path.");
    throw new VaultError("REVISION_CONFLICT", "The note changed since you read it. Read it again and reapply your edit.", { revision: actual });
  }

  async #buildCommit(parent: string, path: string, bytes: Uint8Array, actor: Actor, verb: string, requestId: string) {
    const index = join(this.#work, randomUUID());
    const env = { GIT_INDEX_FILE: index };
    try {
      const blob = await this.git.text(["hash-object", "-w", "--no-filters", "--stdin"], { input: bytes });
      await this.git.raw(["read-tree", parent], { env });
      await this.git.raw(["update-index", "-z", "--index-info"], { env, input: `100644 ${blob}\t${path}\0` });
      const tree = await this.git.text(["write-tree"], { env });
      const changed = (await this.git.raw(["diff-tree", "-r", "-z", "--name-only", "--no-renames", parent, tree])).stdout.toString();
      if (changed !== `${path}\0`) throw new VaultError("IO_ERROR", "The commit would include unrelated changes.");
      const clean = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
      const source = actor.kind === "mcp" ? `mcp (${clean(actor.name)})` : actor.kind;
      const message = `${source}: ${verb} ${clean(path)}\n\nBranchmark-Actor: ${clean(actor.kind)}/${clean(actor.name)}\n${actor.userId ? `Branchmark-User: ${clean(actor.userId)}\n` : ""}Branchmark-Request: ${clean(requestId)}\n`;
      const who = { GIT_AUTHOR_NAME: clean(actor.name).replace(/[<>]/g, "") || "Branchmark", GIT_AUTHOR_EMAIL: `${actor.kind}@branchmark.invalid`,
        GIT_COMMITTER_NAME: "Branchmark", GIT_COMMITTER_EMAIL: "app@branchmark.invalid" };
      const commit = await this.git.text(["commit-tree", tree, "-p", parent], { env: who, input: message });
      return { blob, commit };
    } finally {
      await rm(index, { force: true });
    }
  }

  /** Moves the branch to the prepared commit, then tidies up. Safe to repeat. */
  async #finish(entry: JournalEntry) {
    await this.git.raw(["update-ref", "-m", "branchmark", entry.branch, entry.commit, entry.parent]);
    await this.#onStep("ref");
    await this.#close(entry);
  }

  async #close(entry: JournalEntry) {
    // The normal index only matters to other Git tools, so match HEAD for this path.
    const blob = await this.git.blobAt(entry.branch, entry.path);
    const line = blob ? `100644 ${blob}\t${entry.path}\0` : `0 ${"0".repeat(40)}\t${entry.path}\0`;
    await this.git.raw(["update-index", "-z", "--index-info"], { input: line }).catch(() => {});
    await this.#onStep("index");
    await rm(join(dirname(join(this.root, entry.path)), entry.temp), { force: true });
    await rm(join(this.#pending, `${entry.id}.json`), { force: true });
    await flushDir(this.#pending);
  }

  async #writeJournal(entry: JournalEntry) {
    const draft = join(this.#work, `${entry.id}.json`);
    await writeDurably(draft, JSON.stringify(entry), 0o600);
    await rename(draft, join(this.#pending, `${entry.id}.json`));
    await flushDir(this.#pending);
  }

  /** Completes or cancels interrupted saves by comparing the note and the branch with the journal. */
  async #recover() {
    for (const name of await readdir(this.#pending)) {
      if (!name.endsWith(".json")) continue;
      const entry: JournalEntry = JSON.parse(await readFile(join(this.#pending, name), "utf8"));
      const head = await this.git.text(["rev-parse", "--verify", `${entry.branch}^{commit}`]);
      if (await this.git.isAncestor(entry.commit, head)) { await this.#close(entry); continue; }
      const now = await readOrNull(await resolveNotePath(this.root, entry.path));
      const revision = now && revisionOf(now);
      if (head === entry.parent && revision === entry.newRevision) await this.#finish(entry);
      else if (head === entry.parent && revision === entry.oldRevision) await this.#close(entry);
      else throw new VaultError("COMMIT_PENDING", "An interrupted save needs your review before anything else can change.", { path: entry.path });
    }
  }
}
