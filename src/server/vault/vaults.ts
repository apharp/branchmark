import { randomUUID } from "node:crypto";
import { access, constants, lstat, mkdir, readdir, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { cleanName, type Access, type Accounts, type Grant, type VaultInfo } from "../auth/accounts.ts";
import { VaultError } from "../errors.ts";
import { Git } from "../git/git.ts";
import { SearchIndex, type SearchRequest } from "../search/index.ts";
import { copyInto, overlaps, preview, refused, type Preview } from "./adopt.ts";
import { isHidden, isNote, locate } from "./paths.ts";
import { Vault } from "./vault.ts";

/** Who is asking: a signed-in user, or an API token's grant. Pass a grant whole, so its own limits apply. */
export type Caller = { userId: string } | Grant;

/** What a vault opened for reading offers. */
export type ReadableVault = Pick<Vault, "read" | "list" | "inspect" | "history" | "version" | "compare" | "listTrash" | "subscribe" | "linksBrokenBy" | "attachment" | "fileRevision">;

/** A folder on the server that is not a vault yet: one of the allowed starting points, and a path below it. */
export interface Place { root: number; path: string }

/** Branchmark's own program files. */
const PROGRAM = resolve(import.meta.dirname, "../../..");

/** How often to see whether a vault's history needs packing. */
const PACK_MS = 60 * 60 * 1000;

interface Opened { vault: Vault; index: SearchIndex }

/** Creates and opens vaults. The only way for a request to reach a Vault, so access is always checked. */
export class Vaults {
  #accounts: Accounts;
  #root: string;
  #state: string;
  /** One Vault per id: two would each queue saves without seeing the other. */
  #open = new Map<string, Promise<Opened>>();
  #closed = false;
  #openFrom: string[];
  #adopting: Promise<unknown> = Promise.resolve();

  /** Existing folders can only be opened from below `openFrom`. */
  constructor(accounts: Accounts, root: string, state: string, openFrom: string[] = []) {
    this.#openFrom = openFrom;
    this.#accounts = accounts;
    this.#root = root;
    this.#state = state;
  }

  /** Makes an empty private vault in a new folder named after it. Never reuses an existing folder. */
  async create(ownerId: string, name: string): Promise<VaultInfo> {
    const clean = cleanName(name);
    const id = randomUUID();
    const folder = await this.#newFolder(clean, id);
    const path = join(this.#root, folder);
    try {
      await new Git(path).init();
      this.#accounts.addVault(id, clean, folder, ownerId);
    } catch (error) {
      await rm(path, { recursive: true, force: true }); // made above, so it holds no notes
      throw error;
    }
    return { id, name: clean, folder, ownerId, access: "edit" };
  }

  async #newFolder(name: string, id: string) {
    const slug = name.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "vault";
    await mkdir(this.#root, { recursive: true });
    let folder = slug;
    try {
      await mkdir(join(this.#root, folder));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      folder = `${slug}-${id.slice(0, 8)}`;
      await mkdir(join(this.#root, folder));
    }
    return folder;
  }

  /** Where an administrator may look for existing notes. Reads folder names only. */
  async browse(userId: string, { root, path }: Place): Promise<{ places: string[]; folders: string[]; notes: number }> {
    const places = this.#openFrom.map((p) => basename(p) || p);
    this.#assertAdmin(userId);
    if (!places.length) return { places, folders: [], notes: 0 };
    const entries = await readdir(await this.#place({ root, path }), { withFileTypes: true }).catch(refused);
    const seen = entries.filter((e) => !isHidden(e.name));
    const { compare } = new Intl.Collator("en", { numeric: true });
    return { places, folders: seen.filter((e) => e.isDirectory()).map((e) => e.name).sort(compare),
      notes: seen.filter((e) => e.isFile() && isNote(e.name)).length };
  }

  /** Says what opening a folder would mean. Changes nothing. */
  async preview(userId: string, place: Place): Promise<Preview> {
    this.#assertAdmin(userId);
    return preview(await this.#available(place), this.#root);
  }

  /**
   * Makes a vault from an existing folder, either from a copy or in place. No note is ever changed: in place, only a `.git` folder is added.
   * Everything made here is removed again if a step fails.
   */
  adopt(userId: string, { place, name, copy }: { place: Place; name: string; copy: boolean }): Promise<VaultInfo> {
    const run = this.#adopting.then(async () => {
      this.#assertAdmin(userId);
      const user = this.#accounts.users().find((u) => u.id === userId)!;
      const clean = cleanName(name);
      const source = await this.#available(place);
      const problems = (await preview(source, this.#root))[copy ? "copy" : "inPlace"];
      if (problems.length) throw new VaultError("PRECONDITION_FAILED", problems.join(" "));
      const id = randomUUID();
      const state = join(this.#state, "vaults", id);
      const folder = copy ? await this.#newFolder(clean, id) : source;
      const path = resolve(this.#root, folder);
      const fresh = copy || !(await lstat(join(path, ".git")).catch(() => null));
      try {
        if (copy) await copyInto(source, path);
        if (fresh) await new Git(path).init();
        await (await Vault.open(path, state)).baseline({ kind: "web", name: user.username, userId });
        this.#accounts.addVault(id, clean, folder, userId);
      } catch (error) {
        if (copy) await rm(path, { recursive: true, force: true });
        else if (fresh) await rm(join(path, ".git"), { recursive: true, force: true }); // there was none before
        await rm(state, { recursive: true, force: true });
        throw error;
      }
      return { id, name: clean, folder, ownerId: userId, access: "edit" as const };
    });
    this.#adopting = run.catch(() => {});
    return run;
  }

  #assertAdmin(userId: string) {
    if (!this.#accounts.users().some((u) => u.id === userId && u.admin && !u.disabled))
      throw new VaultError("PERMISSION_DENIED", "Only the administrator can open folders on this computer.");
  }

  async #place({ root, path }: Place): Promise<string> {
    const top = this.#openFrom[root];
    if (!top) throw new VaultError("NOT_FOUND", "There is no such place to open folders from.");
    if (!path) return top;
    const { file, exists } = await locate(top, path, "folder").catch(refused);
    if (!exists) throw new VaultError("NOT_FOUND", "There is no folder at that path.");
    return file;
  }

  /** The folder, if it is not Branchmark's own and shares nothing with a vault. */
  async #available(place: Place): Promise<string> {
    const path = await this.#place(place);
    await mkdir(this.#root, { recursive: true });
    for (const own of [this.#root, this.#state, PROGRAM])
      if (await overlaps(path, own)) throw new VaultError("PRECONDITION_FAILED", "Branchmark keeps its own files there. Choose the folder that holds just your notes.");
    for (const { folder } of this.#accounts.allVaults())
      if (await overlaps(path, resolve(this.#root, folder))) throw new VaultError("ALREADY_EXISTS", "That folder is already a vault, or shares files with one.");
    return path;
  }

  /** Opens every vault, so interrupted changes are finished and outside changes are noticed before anyone asks. */
  async openAll(report: (vaultId: string, error: unknown) => void) {
    for (const { id, folder } of this.#accounts.allVaults()) await this.#opened(id, folder).catch((error) => report(id, error));
  }

  /** Fails when the vault folder or the account database cannot be used. */
  async check() {
    await access(this.#root, constants.R_OK | constants.W_OK);
    this.#accounts.allVaults();
  }

  /** Waits for running changes, then closes every search index. */
  async close() {
    this.#closed = true;
    for (const opened of this.#open.values()) await opened.then(async ({ vault, index }) => { await vault.idle(); await index.close(); }, () => {});
  }

  async search(caller: Caller, vaultId: string, request: SearchRequest) {
    await this.open(caller, vaultId, "read");
    return (await this.#open.get(vaultId)!).index.search(request);
  }

  async rebuildSearch(caller: Caller, vaultId: string) {
    await this.open(caller, vaultId, "edit");
    return (await this.#open.get(vaultId)!).index.rebuild();
  }

  /** Keeps recording outside changes in every vault opened so far, and packs their history. Returns a function that stops it. */
  watch(everyMs = 5_000, report: (vaultId: string, error: unknown) => void = () => {}) {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const packed = new Map<string, number>();
    const pass = async () => {
      const from = performance.now();
      for (const [id, vault] of [...this.#open]) {
        if (stopped) return;
        await vault.then(async (o) => {
          await o.vault.recordOutside();
          if (Date.now() - (packed.get(id) ?? 0) < PACK_MS) return;
          packed.set(id, Date.now());
          await o.vault.pack();
        }).catch((error) => report(id, error)); // one bad vault must not stop the others
      }
      // Large vaults on slow disks are checked less often, so that checking never takes more than about 2% of the time.
      if (!stopped) timer = setTimeout(pass, Math.min(Math.max(everyMs, (performance.now() - from) * 50), 60_000));
    };
    timer = setTimeout(pass, everyMs);
    return () => { stopped = true; clearTimeout(timer); };
  }

  open(caller: Caller, vaultId: string, need: "edit"): Promise<Vault>;
  open(caller: Caller, vaultId: string, need: Access): Promise<ReadableVault>;
  async open(caller: Caller, vaultId: string, need: Access): Promise<Vault> {
    const info = this.#accounts.vaultFor(caller.userId, vaultId);
    if (need === "edit" && info.access !== "edit")
      throw new VaultError("PERMISSION_DENIED", "You can read this vault but not change it.");
    if ("tokenId" in caller) {
      const grant = this.#accounts.currentGrant(caller.tokenId);
      if (!grant || grant.userId !== caller.userId || grant.vaultId !== vaultId)
        throw new VaultError("NOT_FOUND", "There is no such vault.");
      if (need === "edit" && grant.access !== "edit")
        throw new VaultError("PERMISSION_DENIED", "This API token can read this vault but not change it.");
    }
    return (await this.#opened(info.id, info.folder)).vault;
  }

  #opened(id: string, folder: string): Promise<Opened> {
    if (this.#closed) throw new VaultError("IO_ERROR", "The server is stopping.");
    let opened = this.#open.get(id);
    if (!opened) {
      const state = join(this.#state, "vaults", id);
      // A folder opened in place is stored as a full path, which resolve() keeps.
      opened = Vault.open(resolve(this.#root, folder), state).then((vault) => {
        const index = new SearchIndex(vault.root, state);
        vault.subscribe((event) => index.note(event));
        index.refresh().catch(() => {}); // a head start; a search retries and reports any problem
        return { vault, index };
      });
      this.#open.set(id, opened);
      opened.catch(() => this.#open.delete(id)); // let a later request try again
    }
    return opened;
  }
}
