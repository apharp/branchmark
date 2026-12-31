import type { Git } from "../git/git.ts";
import { checkCommit, trailers, type HistoryEntry } from "./history.ts";
import { visible } from "./outside.ts";
import { isNote } from "./paths.ts";

export interface RecentFile { change: "added" | "edited" | "deleted" | "moved"; path: string; /** The old path of a moved file. */ from: string | null }
/** One commit, as shown in the list of recent changes. */
export interface RecentEntry {
  commit: string;
  /** The commit before it. */
  previous: string | null;
  time: string;
  author: string;
  source: HistoryEntry["source"];
  userId: string | null;
  /** "several" covers changes by other programs and Git tools. "links" follows a move with the same `request`. */
  operation: "created" | "edited" | "moved" | "deleted" | "restored" | "links" | "imported" | "several";
  /** The item that was moved, deleted or restored. Null for other changes. */
  from: string | null;
  to: string | null;
  request: string | null;
  /** Why it was changed, in the words of whoever changed it. */
  reason: string | null;
  files: RecentFile[];
  /** How many files the change has beyond those listed. */
  others: number;
}
export interface RecentRequest { /** Only changes older than this commit. */ before?: string; limit?: number; /** Only changes made this way. */ source?: "web" | "mcp" | "outside";
  /** Only this folder. Changes and files elsewhere are left out. */ folder?: string; /** Leaves out pictures and other files. */ notesOnly?: boolean;
  /** Only changes made from this time on, or before this one. */ since?: Date; until?: Date }

const FILES = 50;
const OPERATIONS: Record<string, RecentEntry["operation"]> = { create: "created", attach: "created", edit: "edited", move: "moved", trash: "deleted", restore: "restored", links: "links", import: "imported" };
const CHANGES: Record<string, RecentFile["change"]> = { A: "added", D: "deleted", R: "moved" };
const pathIn = (value: string | undefined) => { try { const path: unknown = JSON.parse(value ?? ""); return typeof path === "string" && visible(path) ? path : null; } catch { return null; } };

async function log(git: Git, args: string[], most: number, wanted: (path: string) => boolean = () => true): Promise<RecentEntry[]> {
  const { stdout } = await git.raw(["log", "-z", "--first-parent", "--diff-merges=first-parent", "-M100%", "--name-status", "--format=%H%x00%P%x00%at%x00%an%x00%B%x00", ...args]);
  const parts = stdout.toString().split("\0");
  const entries: RecentEntry[] = [];
  for (let i = 0; i + 5 < parts.length;) {
    const [commit, parents, time, author, message] = parts.slice(i, i + 5) as [string, string, string, string, string];
    i += 5;
    const files: RecentFile[] = [];
    for (; i < parts.length && !/^[0-9a-f]{40}$/.test(parts[i]!); i++) {
      const letter = /^\n?([A-Z])\d*$/.exec(parts[i]!)?.[1];
      if (!letter) continue;
      const from = letter === "R" ? parts[++i]! : null;
      const path = parts[++i]!;
      if (visible(path) && (wanted(path) || (from !== null && wanted(from)))) files.push({ change: from !== null && !visible(from) ? "added" : CHANGES[letter] ?? "edited", path, from: from !== null && visible(from) ? from : null });
    }
    const found = trailers(message);
    const source = found.get("Actor")?.split("/")[0];
    const operation = OPERATIONS[found.get("Operation") ?? ""] ?? "several";
    entries.push({ commit, previous: parents.split(" ")[0] || null, time: new Date(Number(time) * 1000).toISOString(), author, operation, userId: found.get("User") ?? null, request: found.get("Request") ?? null, reason: found.get("Reason") ?? null,
      source: source === "web" || source === "mcp" || source === "system" || source === "outside" ? source : "external",
      from: pathIn(found.get("From")), to: pathIn(found.get("To")), files: files.slice(0, most), others: Math.max(0, files.length - most) });
  }
  return entries;
}

/** A vault's changes, newest first, without those that only touch hidden files. */
export async function recent(git: Git, { before, limit = 50, source, folder = "", notesOnly = false, since, until }: RecentRequest): Promise<{ entries: RecentEntry[]; /** Where the next page starts. Null at the end. */ next: string | null }> {
  if (before !== undefined) await checkCommit(git, before);
  const wanted = (path: string) => (!folder || path.startsWith(`${folder}/`)) && (!notesOnly || isNote(path));
  const seconds = (time: Date) => Math.ceil(time.getTime() / 1000);
  const entries = await log(git, [...(since ? [`--since-as-filter=@${seconds(since)} +0000`] : []), ...(until ? [`--until=@${seconds(until) - 1} +0000`] : []),
    ...(folder ? ["--full-diff"] : []), ...(source ? ["--fixed-strings", `--author=<${source}@branchmark.invalid>`] : []), `--max-count=${limit + 1}`, ...(before ? ["--skip=1", before] : ["HEAD"]), "--", ...(folder ? [folder] : [])], FILES, wanted);
  const page = entries.slice(0, limit);
  return { entries: page.filter((e) => e.files.length), next: entries.length > limit ? page.at(-1)!.commit : null };
}

/** One commit with all of its files. */
export const recorded = async (git: Git, commit: string) => (await log(git, ["--max-count=1", commit, "--"], Infinity))[0]!;
