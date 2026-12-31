import { lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { blobId, type Git, type GitFile } from "../git/git.ts";
import { isHidden, isNote } from "./paths.ts";
import { hashFile } from "./tree.ts";

/** A difference between the disk and the last commit that Branchmark did not make. */
export interface OutsideChange {
  change: "added" | "edited" | "deleted" | "renamed";
  path: string;
  /** The old path of a rename. */
  from: string | null;
  /** The content on disk, or null for a deletion. */
  blob: string | null;
}
export interface HeldChange extends OutsideChange {
  /** Why it needs a person. An "unsupported" change, such as a file replaced by a link, cannot be accepted. */
  reason: "deleted" | "many" | "hidden" | "unsupported" | /** The vault does not record outside edits by itself. */ "off";
}

/** How long a file must stay the same, so half-written files are left alone. */
export const SETTLE_MS = 10_000;
/** More changes than this at once may be a sync or disk problem. */
export const MANY = 20;

export const changeKey = ({ change, path, from, blob }: OutsideChange) => JSON.stringify([change, path, from, blob]);
/** The paths inside a changeKey(). */
export const keyPaths = (key: string) => { const [, path, from] = JSON.parse(key) as [string, string, string | null]; return from === null ? [path] : [path, from]; };
export const visible = (path: string) => !path.split("/").some(isHidden);

interface Seen { stamp: string; blob: string }
interface OnDisk { type: "file" | "link"; blob: string }
/** Another program can take something away between listing a folder and reading it. Then it is not there. */
const gone = (e: NodeJS.ErrnoException) => { if (e.code === "ENOENT" || e.code === "ENOTDIR") return null; throw e; };

/** Finds outside changes by comparing names and content, not Git's index, which can miss a change of capitals. */
export class OutsideScanner {
  #git: Git;
  /** Hashes of unchanged files, so repeated scans only read what changed. */
  #seen = new Map<string, Seen>();
  constructor(git: Git) { this.#git = git; }

  /** True while someone is partway through a merge or similar with another Git tool. */
  async busy() {
    const names = await readdir(join(this.#git.root, ".git"));
    return ["index.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].some((n) => names.includes(n));
  }

  async scan(commit: string): Promise<{ changes: OutsideChange[]; unsupported: OutsideChange[] }> {
    const tracked = new Map<string, GitFile>((await this.#git.files(commit)).filter((f) => f.mode !== "160000").map((f) => [f.path, f]));
    const disk = await this.#walk(tracked);
    const unsupported: OutsideChange[] = [];
    const edited: OutsideChange[] = [];
    let deleted: GitFile[] = [];
    for (const file of tracked.values()) {
      const now = disk.get(file.path);
      if (!now) deleted.push(file);
      else if ((now.type === "link") !== (file.mode === "120000") || (now.type === "link" && now.blob !== file.blob))
        unsupported.push({ change: "edited", path: file.path, from: null, blob: now.blob });
      else if (now.blob !== file.blob) edited.push({ change: "edited", path: file.path, from: null, blob: now.blob });
    }
    const fresh = await this.#notIgnored([...disk].filter(([path, f]) => !tracked.has(path) && f.type === "file").map(([path]) => path));
    const added = fresh.map((path): OutsideChange => {
      const { blob } = disk.get(path)!;
      // The same content under a new name is a rename. When several fit, only an unchanged file name decides.
      const same = deleted.filter((d) => d.blob === blob && d.mode !== "120000");
      const rivals = fresh.filter((p) => disk.get(p)!.blob === blob).length;
      const named = same.filter((d) => d.path.split("/").at(-1) === path.split("/").at(-1));
      const old = same.length === 1 && rivals === 1 ? same[0] : named.length === 1 ? named[0] : undefined;
      if (!old) return { change: "added", path, from: null, blob };
      deleted = deleted.filter((d) => d !== old);
      return { change: "renamed", path, from: old.path, blob };
    });
    return { unsupported, changes: [...edited, ...added, ...deleted.map((d): OutsideChange => ({ change: "deleted", path: d.path, from: null, blob: null }))] };
  }

  /** Tracked files and possible new notes. Never follows links or enters other repositories. */
  async #walk(tracked: Map<string, GitFile>) {
    const found = new Map<string, OnDisk>();
    const seen = new Map<string, Seen>();
    const visit = async (folder: string) => {
      const listed = readdir(join(this.#git.root, folder), { withFileTypes: true });
      const entries = await (folder ? listed.catch(gone) : listed); // without the vault itself, nothing can be said
      if (!entries) return;
      if (folder && entries.some((e) => e.name.toLowerCase() === ".git")) return;
      for (const entry of entries) {
        const path = folder ? `${folder}/${entry.name}` : entry.name;
        if (path === ".git") continue;
        if (entry.isDirectory()) { await visit(path); continue; }
        if (!tracked.has(path) && !(entry.isFile() && isNote(path) && visible(path))) continue;
        const file = join(this.#git.root, path);
        if (entry.isSymbolicLink()) {
          const target = await readlink(file, { encoding: "buffer" }).catch(gone);
          if (target) found.set(path, { type: "link", blob: blobId(target) });
        }
        if (!entry.isFile()) continue;
        const stat = await lstat(file, { bigint: true }).catch(gone);
        if (!stat) continue;
        const stamp = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join();
        const known = this.#seen.get(path);
        const blob = known?.stamp === stamp ? known.blob : await hashFile(file, Number(stat.size)).catch(gone);
        if (blob === null) continue;
        const now = { stamp, blob };
        seen.set(path, now);
        found.set(path, { type: "file", blob: now.blob });
      }
    };
    await visit("");
    this.#seen = seen;
    return found;
  }

  async #notIgnored(paths: string[]) {
    if (!paths.length) return paths;
    // This command refuses literal paths. A leading "./" keeps it from reading a name as pattern syntax.
    const { stdout } = await this.#git.raw(["--no-literal-pathspecs", "check-ignore", "--no-index", "-z", "--stdin"],
      { input: paths.map((p) => `./${p}\0`).join(""), okCodes: [0, 1] });
    const ignored = new Set(stdout.toString().split("\0").map((p) => p.slice(2)));
    return paths.filter((p) => !ignored.has(p));
  }
}
