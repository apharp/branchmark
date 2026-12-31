import { constants } from "node:fs";
import { access, cp, lstat, readdir, stat, statfs } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { VaultError } from "../errors.ts";
import { Git } from "../git/git.ts";
import { OutsideScanner } from "./outside.ts";
import { isHidden, isNote } from "./paths.ts";
import { MAX_NOTE_BYTES } from "./vault.ts";

/** What is in a folder that may become a vault. Finding out changes nothing. */
export interface Survey {
  notes: number; folders: number;
  /** Files that are not notes. They stay as they are. */
  others: number;
  bytes: number;
  /** Notes too large to open here. */
  large: number;
  links: number;
  /** Folders inside that are Git repositories of their own. */
  repositories: number;
}
export interface Preview extends Survey {
  name: string;
  /** Whether the folder already has a Git history of its own. */
  history: boolean;
  /** Why it cannot be opened in place. Empty when it can. */
  inPlace: string[];
  /** Why it cannot be copied. */
  copy: string[];
  notices: string[];
}

const MAX_ITEMS = 100_000;

/** Turns a refusal by the system into words, because macOS guards folders such as Documents. */
export const refused = (error: unknown): never => {
  if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? ""))
    throw new VaultError("PERMISSION_DENIED", "This computer did not let Branchmark read everything in that folder.");
  throw error;
};

/** Counts what is in a folder. Its own `.git` is left out. */
export async function survey(top: string): Promise<Survey> {
  const found: Survey = { notes: 0, folders: 0, others: 0, bytes: 0, large: 0, links: 0, repositories: 0 };
  let items = 0;
  const visit = async (folder: string, hidden: boolean, own: boolean) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++items > MAX_ITEMS)
        throw new VaultError("LIMIT_EXCEEDED", `That folder holds more than ${MAX_ITEMS.toLocaleString("en")} items. Choose the folder that holds just your notes.`);
      const file = join(folder, entry.name);
      const unseen = hidden || isHidden(entry.name);
      if (entry.name.toLowerCase() === ".git") {
        if (folder === top) continue;
        found.repositories++;
      }
      if (entry.isSymbolicLink()) found.links++;
      else if (entry.isDirectory()) {
        if (!unseen) found.folders++;
        const nested = !own || await lstat(join(file, ".git")).then(() => true, () => false);
        await visit(file, unseen, !nested);
      } else {
        const { size } = await lstat(file);
        found.bytes += size;
        if (!unseen && own && entry.isFile() && isNote(entry.name)) { found.notes++; if (size > MAX_NOTE_BYTES) found.large++; }
        else if (!unseen) found.others++;
      }
    }
  };
  await visit(top, false, true).catch(refused);
  return found;
}

/** The folder and everything above it, by identity, so links and capitals in names cannot hide an overlap. */
async function chain(path: string): Promise<string[]> {
  const ids: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    const found = await stat(at, { bigint: true }).catch(() => null);
    ids.push(found ? `${found.dev}:${found.ino}` : at);
    if (dirname(at) === at) return ids;
  }
}

/** True when the folders are the same or one holds the other. */
export async function overlaps(a: string, b: string) {
  const [up, down] = [await chain(a), await chain(b)];
  return down.includes(up[0]!) || up.includes(down[0]!);
}

/** Why a folder that already is a Git repository cannot be used as it is. */
async function repositoryProblems(path: string): Promise<string[]> {
  const git = new Git(path);
  try { await git.assertSafe(); } catch (error) {
    if (!(error instanceof VaultError)) throw error;
    const keys = ((error.details.keys ?? []) as string[]).map((k) => k.replace(/^([^.]*)\..*\.([^.]*)$/, "$1.$2")); // the middle may hold an address
    return [keys.length ? `Its Git repository uses settings Branchmark does not allow: ${keys.join(", ")}.` : error.message];
  }
  const branch = await git.raw(["symbolic-ref", "--quiet", "HEAD"], { okCodes: [0, 1] });
  const head = await git.raw(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { okCodes: [0, 1] });
  if (branch.code || head.code) return ["Its Git repository has no commits yet, or no branch is checked out."];
  const scanner = new OutsideScanner(git);
  if (await scanner.busy()) return ["Another Git tool is partway through a change in it."];
  const staged = await git.raw(["diff-index", "--cached", "--quiet", "HEAD"], { okCodes: [0, 1] });
  const { changes, unsupported } = await scanner.scan(head.stdout.toString().trim());
  if (staged.code || unsupported.length || changes.some((c) => c.change !== "added"))
    return ["Its Git repository has changes that are not committed yet."];
  return [];
}

/** Looks at a folder without changing anything in it. `vaults` is where copies go. */
export async function preview(path: string, vaults: string): Promise<Preview> {
  const found = await survey(path);
  const own = await lstat(join(path, ".git")).catch(() => null);
  const inPlace: string[] = [];
  if (await access(path, constants.W_OK).then(() => false, () => true)) inPlace.push("Branchmark is not allowed to change files in it.");
  for (let at = dirname(path); !own; at = dirname(at)) {
    if (await lstat(join(at, ".git")).catch(() => null)) { inPlace.push("It is part of a larger Git repository."); break; }
    if (dirname(at) === at) break;
  }
  if (own) inPlace.push(...await repositoryProblems(path));
  const { bavail, bsize } = await statfs(vaults);
  const several = (n: number, one: string, many: string) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
  const notices = [
    ...(/\/(Mobile Documents|CloudStorage|Dropbox|OneDrive|Google Drive)(\/|$)/i.test(path) ? ["A cloud service syncs this folder. Syncing can damage the history Branchmark keeps in it, so a copy is safer."] : []),
    ...(found.large ? [`${several(found.large, "note is", "notes are")} over ${MAX_NOTE_BYTES / 1024 / 1024} MB, so ${found.large === 1 ? "it" : "they"} can be listed but not opened.`] : []),
    ...(found.links ? [`${several(found.links, "link", "links")} to other places will not be followed.`] : []),
    ...(found.repositories ? [`${several(found.repositories, "folder has its", "folders have their")} own Git repository. Notes in there cannot be edited here.`] : []),
  ];
  return { ...found, name: basename(path), history: own !== null, inPlace, notices,
    copy: found.bytes > bavail * bsize ? ["There is not enough free space for a copy."] : [] };
}

/** Copies a folder's content, without its own Git repository, into an empty folder. The original is only read. */
export async function copyInto(from: string, to: string) {
  try {
    for (const name of await readdir(from)) {
      if (name.toLowerCase() === ".git") continue;
      await cp(join(from, name), join(to, name), { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true,
        verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    }
  } catch (error) { refused(error); }
  if (JSON.stringify(await survey(from)) !== JSON.stringify(await survey(to)))
    throw new VaultError("PRECONDITION_FAILED", "The folder changed while it was being copied. Try again.");
}
