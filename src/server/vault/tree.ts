import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, constants, chmod, lstat, mkdir, open, readdir, readlink, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { VaultError } from "../errors.ts";
import { blobId } from "../git/git.ts";

/** One file below a folder. The path is relative to that folder, and empty when the item is itself a note. */
export interface TreeFile { path: string; type: "file" | "link"; mode: number; blob: string }
/** Everything in a folder, including files Git does not track. */
export interface Snapshot { folders: string[]; files: TreeFile[] }

export async function flush(path: string) {
  const handle = await open(path, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}

export async function hashFile(file: string, size: number) {
  const hash = createHash("sha1").update(`blob ${size}\0`);
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function snapshot(top: string): Promise<Snapshot> {
  const result: Snapshot = { folders: [], files: [] };
  const visit = async (path: string) => {
    const file = join(top, path);
    const stat = await lstat(file);
    if (stat.isDirectory()) {
      result.folders.push(path);
      for (const name of (await readdir(file)).sort()) {
        if (name.toLowerCase() === ".git") throw new VaultError("PRECONDITION_FAILED", "The folder contains another Git repository.");
        await visit(path ? `${path}/${name}` : name);
      }
    } else if (stat.isFile()) {
      result.files.push({ path, type: "file", mode: stat.mode & 0o777, blob: await hashFile(file, stat.size) });
    } else if (stat.isSymbolicLink()) {
      result.files.push({ path, type: "link", mode: 0, blob: blobId(await readlink(file, { encoding: "buffer" })) });
    } else throw new VaultError("PRECONDITION_FAILED", "The folder contains something that is not a file or a folder.");
  };
  await visit("");
  return result;
}

export const sameTree = (a: Snapshot, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);
export const treeRevision = (tree: Snapshot) => `tree:${createHash("sha256").update(JSON.stringify(tree)).digest("hex")}`;

/** Copies one file or link without following it, replacing nothing, and flushes it. */
export async function copyItem(from: string, to: string, { type, mode }: TreeFile) {
  if (type === "link") return symlink(await readlink(from, { encoding: "buffer" }), to);
  await copyFile(from, to, constants.COPYFILE_EXCL);
  await flush(to);
  await chmod(to, mode);
}

/** Makes a file's parent folders below a folder this app created. */
export const makeParents = (top: string, path: string) => mkdir(dirname(join(top, path)), { recursive: true, mode: 0o700 });
