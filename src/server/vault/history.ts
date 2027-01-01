import { readFile } from "node:fs/promises";
import { VaultError } from "../errors.ts";
import type { Git } from "../git/git.ts";
import { checkPath, locate } from "./paths.ts";

/** One note as it was in one commit. Its path may differ from today's. */
export interface Version { commit: string; path: string }
export interface HistoryEntry extends Version {
  /** Absent from a "deleted" entry's own commit; restore its `previous` version instead. */
  /** "links" is an update of links after another item moved. */
  action: "created" | "edited" | "moved" | "deleted" | "restored" | "links";
  previous: Version | null;
  time: string;
  author: string;
  /** "outside" was recorded by Branchmark for another program; "external" was committed by another Git tool. */
  source: "web" | "mcp" | "system" | "outside" | "external";
  userId: string | null;
  summary: string;
  /** True when a move was made outside Branchmark and Git only guessed it from similar content. */
  guessed: boolean;
  /** Why it was changed, in the words of whoever changed it. */
  reason: string | null;
}

interface Row { commit: string; parent: string | null; time: string; author: string; message: string; status: string }

async function log(git: Git, from: string, path: string, limit: number): Promise<Row[]> {
  const { stdout } = await git.raw(["log", "-z", `--max-count=${limit}`, "--no-renames", "--diff-merges=first-parent", "--name-status",
    "--format=%H%x00%P%x00%at%x00%an%x00%B%x00", from, "--", path]);
  const parts = stdout.toString().split("\0");
  const rows: Row[] = [];
  for (let i = 0; i + 5 < parts.length;) {
    const [commit, parents, time, author, message] = parts.slice(i, i + 5) as [string, string, string, string, string];
    i += 5;
    let status = "";
    for (; i < parts.length && !/^[0-9a-f]{40}$/.test(parts[i]!); i++) {
      const letter = parts[i]!.match(/^\n?([A-Z])$/)?.[1];
      if (letter && parts[i + 1] === path) status = letter;
      if (letter) i++;
    }
    if (status) rows.push({ commit, parent: parents.split(" ")[0] || null, time: new Date(Number(time) * 1000).toISOString(), author, message, status });
  }
  return rows;
}

export function trailers(message: string) {
  return new Map([...message.matchAll(/^Branchmark-(\w+): (.*)$/gm)].map((m) => [m[1]!, m[2]!]));
}

function movedPaths(message: string): { from: string; to: string } | null {
  const found = trailers(message);
  if (found.get("Operation") !== "move") return null;
  try {
    const [from, to] = [JSON.parse(found.get("From") ?? ""), JSON.parse(found.get("To") ?? "")];
    return typeof from === "string" && typeof to === "string" ? { from, to } : null;
  } catch { return null; }
}

/** The path as it was before (or after) a move of itself or of a folder above it. */
const follow = (path: string, from: string, to: string) =>
  path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : null;

/** The other end of a move that added or removed this path in this commit. */
async function otherEnd(git: Git, row: Row, path: string): Promise<{ path: string; guessed: boolean } | null> {
  if (!row.parent) return null;
  const added = row.status === "A";
  const recorded = movedPaths(row.message);
  if (recorded) {
    const other = added ? follow(path, recorded.to, recorded.from) : follow(path, recorded.from, recorded.to);
    const [old, now] = added ? [other, path] : [path, other];
    // Anyone can write a commit message, so believe it only when the content agrees.
    if (old && now) {
      const blob = await git.blobAt(row.parent, old);
      if (blob && blob === await git.blobAt(row.commit, now)) return { path: other!, guessed: false };
    }
  }
  const known = trailers(row.message);
  if (known.has("Request") && known.get("Operation") !== "record") return null; // Branchmark names its own moves
  const { stdout } = await git.raw(["diff-tree", "-r", "-z", "-M", "--diff-filter=R", "--name-status", row.parent, row.commit]);
  const parts = stdout.toString().split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [, old, now] = parts.slice(i, i + 3) as [string, string, string];
    if (added && now === path) return { path: old, guessed: true };
    if (!added && old === path) return { path: now, guessed: true };
  }
  return null;
}

/** A note's commits, newest first, followed back through moves. */
export async function history(git: Git, path: string, limit: number): Promise<{ entries: HistoryEntry[]; more: boolean }> {
  checkPath(path, "note");
  const entries: HistoryEntry[] = [];
  let from: string | null = await git.text(["rev-parse", "--verify", "HEAD^{commit}"]);
  walk: while (from && entries.length <= limit) {
    const rows: Row[] = await log(git, from, path, limit + 1 - entries.length);
    from = null;
    for (const row of rows) {
      const other = row.status === "A" || (row.status === "D" && entries.length) ? await otherEnd(git, row, path) : null;
      if (row.status === "D" && other) break walk; // an older note that moved away from this path
      const found = trailers(row.message);
      const source = found.get("Actor")?.split("/")[0];
      entries.push({
        commit: row.commit, path, time: row.time, author: row.author, summary: row.message.split("\n")[0]!,
        action: other ? "moved" : row.status === "D" ? "deleted" : found.get("Operation") === "restore" ? "restored" : found.get("Operation") === "links" ? "links" : row.status === "A" ? "created" : "edited",
        previous: row.parent && (row.status !== "A" || other) ? { commit: row.parent, path: other?.path ?? path } : null,
        source: source === "web" || source === "mcp" || source === "system" || source === "outside" ? source : "external",
        userId: found.get("User") ?? null, guessed: other?.guessed ?? false, reason: found.get("Reason") ?? null,
      });
      if (other) { from = row.parent; path = other.path; continue walk; }
    }
  }
  return { entries: entries.slice(0, limit), more: entries.length > limit };
}

/** Refuses commits that are not in the vault's own history. */
export async function checkCommit(git: Git, commit: string) {
  if (!/^[0-9a-f]{40}$/.test(commit) || (await git.raw(["merge-base", "--is-ancestor", commit, "HEAD"], { okCodes: [0, 1, 128] })).code !== 0)
    throw new VaultError("NOT_FOUND", "There is no such version.");
}

/** A note as it was right after each of these commits, found under the name it had then. Null where there was no such note. */
export async function versionsAt(git: Git, path: string, commits: string[]): Promise<(Version | null)[]> {
  checkPath(path, "note");
  for (const commit of commits) await checkCommit(git, commit);
  const moves = (await history(git, path, 1_000_000)).entries.filter((e) => e.action === "moved" && e.previous);
  return Promise.all(commits.map(async (commit) => {
    let name = path;
    for (const { previous } of moves) {
      if (!(await git.isAncestor(commit, previous!.commit))) break;
      name = previous!.path;
    }
    return await git.blobAt(commit, name) ? { commit, path: name } : null;
  }));
}

/** Where a note that is no longer at this path was moved to, if Branchmark moved it. */
export async function movedTo(git: Git, path: string): Promise<string | null> {
  const [last] = await log(git, "HEAD", path, 1);
  const other = last?.status === "D" ? await otherEnd(git, last, path) : null;
  return other && !other.guessed ? other.path : null;
}

/** Finds a version's blob. Only commits in the vault's own history count. */
async function blobOf(git: Git, { commit, path }: Version): Promise<string> {
  checkPath(path, "note");
  await checkCommit(git, commit);
  const file = (await git.files(commit, path)).find((f) => f.path === path);
  if (!file || file.mode === "160000") throw new VaultError("NOT_FOUND", "There is no such version.");
  return file.blob;
}

export const readVersion = async (git: Git, version: Version) =>
  (await git.raw(["cat-file", "blob", await blobOf(git, version)])).stdout;

type Side = Version | { current: string } | null;
/** Line changes between two versions, or up to or from the note on disk. Null stands for no note. */
export async function compare(git: Git, older: Side, newer: Side) {
  const empty = () => git.text(["hash-object", "-w", "--stdin"], { input: "" });
  const onDisk = async (path: string) => {
    const { file, exists } = await locate(git.root, path, "note");
    if (!exists) throw new VaultError("NOT_FOUND", "There is no note at that path.");
    return file;
  };
  // Git compares a file on disk only as the newer side, so as the older one it is stored first.
  const a = !older ? await empty() : "current" in older ? await git.text(["hash-object", "-w", "--no-filters", "--stdin"], { input: await readFile(await onDisk(older.current)) }) : await blobOf(git, older);
  let b: string[];
  if (newer && "current" in newer) {
    await onDisk(newer.current);
    b = ["--", newer.current];
  } else b = [newer ? await blobOf(git, newer) : await empty()];
  const patch = (await git.raw(["diff", "--no-ext-diff", "--no-textconv", "--no-color", a, ...b])).stdout.toString();
  const start = patch.search(/^@@ /m);
  return { patch: start < 0 ? "" : patch.slice(start), binary: /^Binary files .* differ$/m.test(patch.slice(0, start < 0 ? undefined : start)) };
}
