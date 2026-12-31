import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { chmod, cp, lstat, mkdir, readFile, readdir, readlink, rename, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { Accounts } from "./auth/accounts.ts";
import { Git, blobId } from "./git/git.ts";
import { lockState, waitForLock } from "./lock.ts";
import { overlaps, survey } from "./vault/adopt.ts";
import { hashFile } from "./vault/tree.ts";
import { Vault } from "./vault/vault.ts";

/** Raise when the layout changes, so an older version does not misread a newer backup. */
const FORMAT = 1;
const NAME = /^branchmark-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ(\.part)?$/;

interface Manifest {
  format: number; made: string;
  /** False when a vault could not be copied. */
  complete: boolean;
  /** Made on a schedule, so it may also be removed on one. */
  nightly?: boolean;
  /** Covers the name and content of every other file in the backup. */
  digest: string;
  vaults: { id: string; name: string; /** Its folder below `vaults`, or null when it is missing here. */ folder: string | null; notes: number }[];
}
export interface Report { folder: string; vaults: { name: string; notes: number }[]; /** What a person needs to know, in full sentences. */ problems: string[]; complete: boolean }

/** What the status page says about the last backup. */
export interface LastBackup { made: string; complete: boolean }

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Copies a folder exactly. Sockets and similar are left out, as are locks of other Git tools. */
async function copyTree(from: string, to: string) {
  const plain = async (path: string) => {
    if (/(^|\/)\.git\/(.*\/)?[^/]+\.lock$/.test(relative(from, path))) return false;
    const stat = await lstat(path);
    return stat.isFile() || stat.isDirectory() || stat.isSymbolicLink();
  };
  for (let attempt = 1; ; attempt++) {
    try {
      return await cp(from, to, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE, filter: plain });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || attempt === 3 || !existsSync(from)) throw error;
      await rm(to, { recursive: true, force: true }); // another program removed a file meanwhile
    }
  }
}

async function digestOf(top: string): Promise<string> {
  const hash = createHash("sha256");
  const visit = async (path: string) => {
    for (const name of (await readdir(join(top, path))).sort()) {
      const at = path ? `${path}/${name}` : name;
      if (at === "backup.json" || name === ".DS_Store") continue;
      const stat = await lstat(join(top, at));
      if (stat.isDirectory()) await visit(at);
      else hash.update(JSON.stringify([at, stat.isSymbolicLink() ? `link:${blobId(await readlink(join(top, at), { encoding: "buffer" }))}` : await hashFile(join(top, at), stat.size)]));
    }
  };
  await visit("");
  return hash.digest("hex");
}

/** A repository may borrow objects from another one on this computer. A backup must hold them itself. */
async function ownObjects(source: string, copy: string) {
  const list = join(copy, ".git/objects/info/alternates");
  const borrowed = await readFile(list, "utf8").catch(() => null);
  if (borrowed === null) return;
  await writeFile(list, borrowed.split("\n").filter(Boolean).map((line) => `${resolve(source, ".git/objects", line)}\n`).join(""));
  await new Git(copy).raw(["repack", "-a", "-d", "-q"]);
  await rm(list);
}

/**
 * Copies every vault, its whole history, its trash and the accounts into a new folder. Safe while the server runs: changes to a vault wait while it is copied.
 * With `keep`, older backups beyond that number are removed, but only after a complete one. A nightly one counts and removes only other nightly ones.
 */
export async function backUp({ vaults: root, state, to, keep, nightly = false }: { vaults: string; state: string; to: string; keep?: number | undefined; nightly?: boolean }): Promise<Report> {
  if (!existsSync(join(state, "app.sqlite"))) throw new Error("There is nothing to back up: STATE_ROOT holds no Branchmark accounts.");
  if (!(await lstat(to).catch(() => null))?.isDirectory()) throw new Error("The folder for backups does not exist. Make it first, so that a missing disk is noticed.");
  const accounts = new Accounts(state);
  const made = new Date();
  const final = join(to, `branchmark-${made.toISOString().slice(0, 19).replaceAll(":", "-")}Z`);
  const part = `${final}.part`;
  try {
    for (const own of [root, state, ...accounts.allVaults().map((v) => resolve(root, v.folder))])
      if (await overlaps(to, own)) throw new Error("Choose a folder for backups that is outside the vaults and the state folder, and does not hold them.");
    if (existsSync(final)) throw new Error("A backup was made this very second. Try again.");
    await mkdir(part, { mode: 0o700 });
    await mkdir(join(part, "vaults"));
    await mkdir(join(part, "state"));
    accounts.copyTo(join(part, "app.sqlite"));

    const report: Report = { folder: final, vaults: [], problems: [], complete: true };
    const manifest: Manifest = { format: FORMAT, made: made.toISOString(), complete: true, ...(nightly && { nightly }), digest: "", vaults: [] };
    const taken = new Set<string>();
    for (const { id, name, folder, removed } of accounts.allVaults()) {
      const source = resolve(root, folder);
      if (removed && !existsSync(source)) continue; // removed in the app, and then deleted on purpose
      const own = join(state, "vaults", id);
      let place = basename(source);
      if (taken.has(place.toLowerCase())) place = `${place}-${id.slice(0, 8)}`;
      taken.add(place.toLowerCase());
      const copy = join(part, "vaults", place);
      try {
        await lstat(join(source, ".git"));
        // Opening a vault finishes anything interrupted. If that needs a person, the copy keeps it as it is.
        await Vault.open(source, own).catch((error) => { report.problems.push(`${name} was copied as it is, but it needs attention: ${messageOf(error)}`); });
        await mkdir(own, { recursive: true });
        const unlock = await waitForLock(join(own, "vault.lock"));
        try {
          await copyTree(source, copy);
          for (const kept of ["pending", "trash"]) if (existsSync(join(own, kept))) await copyTree(join(own, kept), join(part, "state", id, kept));
        } finally { unlock(); }
        await ownObjects(source, copy);
        await new Git(copy).raw(["fsck", "--no-dangling", "--no-progress"]);
        const { notes } = await survey(copy);
        manifest.vaults.push({ id, name, folder: place, notes });
        report.vaults.push({ name, notes });
      } catch (error) {
        // The other vaults are still worth having.
        report.complete = manifest.complete = false;
        report.problems.push(`${name} is NOT in this backup: ${messageOf(error)}`);
        for (const made of [copy, join(part, "state", id)]) await rm(made, { recursive: true, force: true });
        manifest.vaults.push({ id, name, folder: null, notes: 0 });
      }
    }
    manifest.digest = await digestOf(part);
    await writeFile(join(part, "backup.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    await promisify(execFile)("sync"); // everything is on the disk before the backup gets its real name
    await rename(part, final);
    accounts.setFact("backup", JSON.stringify({ made: manifest.made, complete: report.complete } satisfies LastBackup));
    if (keep && nightly) await pruneNightly(to, keep);
    else if (keep && report.complete) await prune(to, keep);
    return report;
  } catch (error) {
    await rm(part, { recursive: true, force: true });
    throw error;
  } finally { accounts.close(); }
}

/** Removes everything older than the last `keep` complete backups. Touches only folders named like backups. */
async function prune(to: string, keep: number) {
  let complete = 0;
  for (const name of (await readdir(to)).filter((n) => NAME.test(n)).sort().reverse()) {
    if (complete >= keep) await rm(join(to, name), { recursive: true, force: true });
    else if (!name.endsWith(".part") && (await readManifest(join(to, name)).catch(() => null))?.complete) complete++;
  }
}

/** The same for nightly ones. Backups made by hand stay. Incomplete ones are counted apart, so that they cannot push out a good one or fill the disk. */
async function pruneNightly(to: string, keep: number) {
  const seen = { complete: 0, incomplete: 0 };
  for (const name of (await readdir(to)).filter((n) => NAME.test(n) && !n.endsWith(".part")).sort().reverse()) {
    const manifest = await readManifest(join(to, name)).catch(() => null);
    if (manifest?.nightly && ++seen[manifest.complete ? "complete" : "incomplete"] > keep) await rm(join(to, name), { recursive: true, force: true });
  }
}

async function readManifest(backup: string): Promise<Manifest> {
  const text = await readFile(join(backup, "backup.json"), "utf8").catch(() => null);
  if (text === null) throw new Error("That folder is not a finished Branchmark backup.");
  const manifest = JSON.parse(text) as Manifest;
  if (manifest.format !== FORMAT) throw new Error("That backup was made by a newer version of Branchmark.");
  return manifest;
}

const used = async (folder: string) => (await readdir(folder).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return []; throw e; })).filter((n) => n !== ".DS_Store");

/**
 * Rebuilds an installation from a backup, only into empty folders, so nothing can be replaced. The backup is only read.
 * Vaults that were opened in place come back inside the vaults folder, never at their old address.
 */
export async function restoreBackup({ vaults: root, state, from }: { vaults: string; state: string; from: string }): Promise<Report> {
  const manifest = await readManifest(from);
  if (await digestOf(from) !== manifest.digest) throw new Error("The backup is damaged or incomplete: its files are not the ones that were written. Use another one.");
  for (const [name, folder] of [["VAULT_ROOT", root], ["STATE_ROOT", state]] as const) {
    if ((await used(folder)).length) throw new Error(`${name} is not empty. Restore only into empty folders, so nothing is replaced.`);
    if (await overlaps(from, folder)) throw new Error("The backup cannot be inside the folders being restored.");
  }
  await mkdir(root, { recursive: true });
  const unlock = lockState(state);
  try {
    const report: Report = { folder: from, vaults: [], problems: [], complete: manifest.complete };
    await mkdir(join(state, "vaults"), { mode: 0o700 });
    for (const { id, folder } of manifest.vaults) {
      if (folder === null) continue;
      await copyTree(join(from, "vaults", folder), join(root, folder));
      if (existsSync(join(from, "state", id))) await copyTree(join(from, "state", id), join(state, "vaults", id));
    }
    await cp(join(from, "app.sqlite"), join(state, "app.sqlite"));
    await chmod(join(state, "app.sqlite"), 0o600);
    const accounts = new Accounts(state);
    try {
      for (const { id, name, folder, notes } of manifest.vaults) {
        if (folder === null) { report.problems.push(`${name} was not in this backup.`); continue; }
        accounts.setVaultFolder(id, folder);
        await Vault.open(join(root, folder), join(state, "vaults", id)).catch((error) => { report.problems.push(`${name} is back, but it needs attention: ${messageOf(error)}`); });
        report.vaults.push({ name, notes });
      }
    } finally { accounts.close(); }
    return report;
  } catch (error) {
    // Both folders were empty, so everything in them was put there above.
    for (const folder of [root, state]) for (const name of await used(folder)) await rm(join(folder, name), { recursive: true, force: true });
    throw error;
  } finally { unlock(); }
}
