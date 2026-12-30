import { chmod, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { VaultError } from "../errors.ts";
import type { Git } from "../git/git.ts";
import type { Kind } from "./paths.ts";
import { copyItem, flush, makeParents, sameTree, snapshot, type Snapshot } from "./tree.ts";

/** What is needed to put a deleted note or folder back exactly, empty folders included. */
export interface TrashItem {
  id: string; path: string; kind: Kind; deletedAt: string; deletedBy: string; userId: string | null;
  /** Null when Git tracked nothing in it. */
  commit: string | null;
  tree: Snapshot;
  /** Git file modes by path. These come back from Git; every other file is kept here. */
  tracked: Record<string, string>;
}

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isMissing = (e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; };

/** Deleted items in the state folder. An item named `.part` is not finished, or is being removed. */
export class Trash {
  #dir: string;
  constructor(state: string) { this.#dir = join(state, "trash"); }

  #part(id: string) { return join(this.#dir, `${id}.part`); }

  /** Removes leftovers. Only safe once no interrupted operation is waiting. */
  async prepare() {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(this.#dir)) if (name.endsWith(".part")) await rm(join(this.#dir, name), { recursive: true, force: true });
  }

  /** Copies what Git does not hold, and checks the copies, before anything is deleted. */
  async stage(item: TrashItem, source: string) {
    const top = this.#part(item.id);
    await mkdir(top, { recursive: true, mode: 0o700 });
    const folders = new Set([top]);
    for (const file of item.tree.files) {
      if (Object.hasOwn(item.tracked, file.path)) continue;
      const to = join(top, "files", file.path);
      await makeParents(top, join("files", file.path));
      await copyItem(join(source, file.path), to, file);
      const [copy] = (await snapshot(to)).files;
      if (copy?.blob !== file.blob) throw new VaultError("REVISION_CONFLICT", "A file changed while it was being moved to the trash. Try again.");
      for (let dir = join(to, ".."); dir !== top; dir = join(dir, "..")) folders.add(dir);
    }
    await writeFile(join(top, "item.json"), JSON.stringify(item), { mode: 0o600, flush: true });
    for (const dir of folders) await flush(dir);
    await flush(this.#dir);
  }

  async read(id: string, staged = false): Promise<TrashItem> {
    const missing = new VaultError("NOT_FOUND", "There is no such item in the trash.");
    if (!ID.test(id)) throw missing;
    const text = await readFile(join(staged ? this.#part(id) : join(this.#dir, id), "item.json"), "utf8").catch(isMissing);
    if (text === undefined) throw missing;
    return JSON.parse(text);
  }

  async has(id: string) { return (await readdir(this.#dir)).includes(id); }

  async list(): Promise<TrashItem[]> {
    const items: TrashItem[] = [];
    for (const name of await readdir(this.#dir)) {
      if (!ID.test(name)) continue;
      const item = await this.read(name).catch((e) => { if (e instanceof VaultError) return null; throw e; }); // restored meanwhile
      if (item) items.push(item);
    }
    return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  /** Lists a staged item. Safe to repeat. */
  async keep(id: string) {
    await rename(this.#part(id), join(this.#dir, id)).catch(isMissing);
    await flush(this.#dir);
  }

  async discard(id: string) {
    await rename(join(this.#dir, id), this.#part(id)).catch(isMissing);
    await rm(this.#part(id), { recursive: true, force: true });
    await flush(this.#dir);
  }

  async unstage(id: string) { await rm(this.#part(id), { recursive: true, force: true }); }

  /** Rebuilds an item at a new path and proves it matches what was deleted. */
  async rebuild(item: TrashItem, git: Git, to: string) {
    for (const folder of item.tree.folders) await mkdir(join(to, folder));
    const fromGit = item.tree.files.filter((f) => Object.hasOwn(item.tracked, f.path));
    const blobs = git.blobs(fromGit.map((f) => f.blob));
    let writing: Promise<void>[] = [];
    for (const file of fromGit) {
      const { value } = await blobs.next();
      writing.push(copyBytes(join(to, file.path), value as Buffer, file));
      if (writing.length < 32) continue; // flushing files one by one is slow
      await settle(writing);
      writing = [];
    }
    await settle(writing);
    for (const file of item.tree.files)
      if (!Object.hasOwn(item.tracked, file.path)) await copyItem(join(this.#dir, item.id, "files", file.path), join(to, file.path), file);
    for (const folder of [...item.tree.folders].reverse()) await flush(join(to, folder));
    if (!sameTree(await snapshot(to), item.tree))
      throw new VaultError("IO_ERROR", `${basename(item.path)} could not be rebuilt exactly, so nothing was restored.`);
  }
}

/** Waits for every write to stop before reporting a failure, so a cleanup cannot race with one. */
async function settle(writing: Promise<void>[]) {
  for (const result of await Promise.allSettled(writing)) if (result.status === "rejected") throw result.reason;
}

async function copyBytes(to: string, bytes: Buffer, { type, mode }: Snapshot["files"][number]) {
  if (type === "link") return symlink(bytes, to);
  await writeFile(to, bytes, { flag: "wx", flush: true });
  await chmod(to, mode);
}
