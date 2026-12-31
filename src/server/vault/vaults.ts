import { randomUUID } from "node:crypto";
import { access, constants, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { cleanName, type Access, type Accounts, type Grant, type VaultInfo } from "../auth/accounts.ts";
import { VaultError } from "../errors.ts";
import { Git } from "../git/git.ts";
import { SearchIndex, type SearchRequest } from "../search/index.ts";
import { Vault } from "./vault.ts";

/** Who is asking: a signed-in user, or an API token's grant. Pass a grant whole, so its own limits apply. */
export type Caller = { userId: string } | Grant;

/** What a vault opened for reading offers. */
export type ReadableVault = Pick<Vault, "read" | "list" | "inspect" | "history" | "version" | "compare" | "listTrash" | "subscribe">;

interface Opened { vault: Vault; index: SearchIndex }

/** Creates and opens vaults. The only way for a request to reach a Vault, so access is always checked. */
export class Vaults {
  #accounts: Accounts;
  #root: string;
  #state: string;
  /** One Vault per id: two would each queue saves without seeing the other. */
  #open = new Map<string, Promise<Opened>>();
  #closed = false;

  constructor(accounts: Accounts, root: string, state: string) {
    this.#accounts = accounts;
    this.#root = root;
    this.#state = state;
  }

  /** Makes an empty private vault in a new folder named after it. Never reuses an existing folder. */
  async create(ownerId: string, name: string): Promise<VaultInfo> {
    const clean = cleanName(name);
    const id = randomUUID();
    const slug = clean.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "vault";
    await mkdir(this.#root, { recursive: true });
    let folder = slug;
    try {
      await mkdir(join(this.#root, folder));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      folder = `${slug}-${id.slice(0, 8)}`;
      await mkdir(join(this.#root, folder));
    }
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

  /** Keeps recording outside changes in every vault opened so far. Returns a function that stops it. */
  watch(everyMs = 5_000, report: (vaultId: string, error: unknown) => void = () => {}) {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const pass = async () => {
      for (const [id, vault] of [...this.#open]) {
        if (stopped) return;
        await vault.then((o) => o.vault.recordOutside()).catch((error) => report(id, error)); // one bad vault must not stop the others
      }
      if (!stopped) timer = setTimeout(pass, everyMs);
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
      opened = Vault.open(join(this.#root, folder), state).then((vault) => {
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
