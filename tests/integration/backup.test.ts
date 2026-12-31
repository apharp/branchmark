import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Accounts } from "../../src/server/auth/accounts.ts";
import { backUp, restoreBackup } from "../../src/server/backup.ts";
import { Vaults } from "../../src/server/vault/vaults.ts";
import { PASSWORD, bytes, makeSite } from "../helpers/vault.ts";

const actor = { kind: "web", name: "andy" } as const;
const MIXED = "\uFEFFone\r\ntwo\nthree\r\n";

/** An installation with something of every kind that a backup must hold. */
async function makeFull() {
  const site = makeSite();
  const user = await site.accounts.createUser("andy", PASSWORD);
  const { id } = await site.vaults.create(user.id, "Notes");
  const caller = { userId: user.id };
  const vault = await site.vaults.open(caller, id, "edit");
  const first = await vault.save({ path: "Deep/er/Mixed.md", expected: null, bytes: bytes(MIXED), actor });
  await vault.save({ path: "Deep/er/Mixed.md", expected: first.revision, bytes: bytes("changed\n"), actor });
  await vault.createFolder("Empty/Folder");
  const root = join(site.root, "notes");
  writeFileSync(join(root, "Deep/loose.pdf"), "%PDF- not in Git");
  await vault.save({ path: "Gone/a.md", expected: null, bytes: bytes("deleted note\n"), actor });
  writeFileSync(join(root, "Gone/data.bin"), "deleted, never in Git");
  const { id: trashed } = await vault.trash({ path: "Gone", kind: "folder", expected: (await vault.inspect("Gone")).revision, actor });
  mkdirSync(join(site.outside, "Mine"));
  writeFileSync(join(site.outside, "Mine/Here.md"), "in place\n");
  const mine = await site.vaults.adopt(user.id, { place: { root: 0, path: "Mine" }, name: "Mine", copy: false });
  const { token } = site.accounts.createToken(user.id, id, "Claude", "edit");
  const { session } = (await site.accounts.signIn("andy", PASSWORD))!;
  const base = mkdtempSync(join(tmpdir(), "branchmark-backups-"));
  return { ...site, user, caller, id, mine: mine.id, vault, notes: root, first, trashed, token, session, to: base, places: { vaults: site.root, state: site.state, to: base } };
}
const empty = () => { const base = mkdtempSync(join(tmpdir(), "branchmark-")); return { vaults: join(base, "vaults"), state: join(base, "state") }; };

describe("backup and restore", () => {
  it("T11: rebuilds everything in a clean place, history and trash included", async () => {
    const s = await makeFull();
    const made = await backUp(s.places);
    expect(made).toMatchObject({ complete: true, problems: [], vaults: expect.arrayContaining([{ name: "Notes", notes: 1 }, { name: "Mine", notes: 1 }]) });
    expect(statSync(made.folder).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(made.folder, "vaults/notes/Deep/er/Mixed.md"), "utf8")).toBe("changed\n"); // readable without Branchmark
    const before = await s.vault.history("Deep/er/Mixed.md");
    await s.vaults.close(); s.accounts.close();
    rmSync(s.root, { recursive: true }); rmSync(s.state, { recursive: true }); rmSync(s.outside, { recursive: true });

    const clean = empty();
    expect(await restoreBackup({ ...clean, from: made.folder })).toMatchObject({ complete: true, problems: [] });
    expect(existsSync(s.outside)).toBe(false); // nothing outside the new folders
    const accounts = new Accounts(clean.state);
    const vaults = new Vaults(accounts, clean.vaults, clean.state);
    expect(await accounts.checkPassword("andy", PASSWORD)).toMatchObject({ admin: true });
    expect(accounts.findGrant(`Bearer ${s.token}`)).toMatchObject({ vaultId: s.id, access: "edit" });
    expect(accounts.sessionUser(s.session)).toBeNull();
    const vault = await vaults.open(s.caller, s.id, "edit");
    expect(await vault.history("Deep/er/Mixed.md")).toEqual(before);
    expect((await vault.listOutside())).toEqual({ waiting: [], held: [] });
    expect(await vault.list("Empty")).toMatchObject({ folders: ["Folder"] });
    expect(readFileSync(join(clean.vaults, "notes/Deep/loose.pdf"), "utf8")).toBe("%PDF- not in Git");
    const now = await vault.read("Deep/er/Mixed.md");
    await vault.restoreVersion({ path: "Deep/er/Mixed.md", expected: now.revision, version: { commit: s.first.commit, path: "Deep/er/Mixed.md" }, actor });
    expect(readFileSync(join(clean.vaults, "notes/Deep/er/Mixed.md"), "utf8")).toBe(MIXED);
    await vault.restoreTrash({ id: s.trashed, actor });
    expect(readFileSync(join(clean.vaults, "notes/Gone/data.bin"), "utf8")).toBe("deleted, never in Git");
    expect((await vaults.search(s.caller, s.id, { query: "deleted" })).results.map((r) => r.path)).toEqual(["Gone/a.md"]);
    expect((await (await vaults.open(s.caller, s.mine, "read")).read("Here.md")).bytes.toString()).toBe("in place\n");
    await vaults.close(); accounts.close();
  });

  it("refuses a damaged backup and folders that are in use, and leaves both alone", async () => {
    const s = await makeFull();
    const { folder } = await backUp(s.places);
    await expect(restoreBackup({ vaults: s.root, state: s.state, from: folder })).rejects.toThrow("VAULT_ROOT is not empty");
    expect(readFileSync(join(s.notes, "Deep/er/Mixed.md"), "utf8")).toBe("changed\n");
    const damaged = `${folder}-copy`;
    cpSync(folder, damaged, { recursive: true });
    appendFileSync(join(damaged, "vaults/notes/Deep/er/Mixed.md"), "x");
    const clean = empty();
    await expect(restoreBackup({ ...clean, from: damaged })).rejects.toThrow("damaged");
    expect(existsSync(clean.vaults)).toBe(false);
    await expect(restoreBackup({ ...clean, from: s.outside })).rejects.toThrow("not a finished Branchmark backup");
    // A restore that fails halfway leaves the folders empty, so it can be tried again.
    mkdirSync(clean.vaults); mkdirSync(clean.state);
    if (process.getuid?.() !== 0) {
      chmodSync(clean.vaults, 0o500);
      await expect(restoreBackup({ ...clean, from: folder })).rejects.toThrow();
      expect(readdirSync(clean.state)).toEqual([]);
      chmodSync(clean.vaults, 0o700);
    }
    await restoreBackup({ ...clean, from: folder });
    await s.vaults.close(); s.accounts.close();
  });

  it("keeps the wanted number, but removes nothing when a vault is missing", async () => {
    const s = await makeFull();
    writeFileSync(join(s.to, "other.txt"), "not ours");
    const backups = () => readdirSync(s.to).filter((n) => n.startsWith("branchmark-")).length;
    const next = async (keep?: number) => { const made = await backUp({ ...s.places, keep }); await new Promise((r) => setTimeout(r, 1000)); return made; };
    await next(); await next(); await next(2);
    expect(backups()).toBe(2);
    const away = join(s.outside, "Moved away");
    renameSync(join(s.outside, "Mine"), away);
    const partial = await next(1);
    expect(partial).toMatchObject({ complete: false, vaults: [{ name: "Notes", notes: 1 }], problems: [expect.stringContaining("Mine is NOT in this backup")] });
    expect(backups()).toBe(3);
    const clean = empty();
    expect(await restoreBackup({ ...clean, from: partial.folder })).toMatchObject({ complete: false, problems: ["Mine was not in this backup."] });
    renameSync(away, join(s.outside, "Mine"));
    await next(1);
    expect(backups()).toBe(1);
    expect(existsSync(join(s.to, "other.txt"))).toBe(true);
    await expect(backUp({ ...s.places, to: s.notes })).rejects.toThrow("outside the vaults");
    await expect(backUp({ ...s.places, to: join(s.to, "missing") })).rejects.toThrow("does not exist");
    await expect(backUp({ ...s.places, state: s.outside })).rejects.toThrow("nothing to back up");
    await s.vaults.close(); s.accounts.close();
  });

  it("copies a consistent state from another process while notes are being saved and moved", async () => {
    const s = await makeFull();
    const command = spawn(process.execPath, ["src/server/admin.ts", "backup", s.to], { env: { ...process.env, VAULT_ROOT: s.root, STATE_ROOT: s.state } });
    let output = "";
    for (const stream of [command.stdout, command.stderr]) stream.on("data", (c) => { output += c; });
    let running = true;
    const exit = new Promise((resolve) => command.on("exit", (code) => { running = false; resolve(code); }));
    let path = "Busy.md";
    let { revision } = await s.vault.save({ path, expected: null, bytes: bytes("0"), actor });
    for (let i = 1; running; i++) {
      ({ revision } = await s.vault.save({ path, expected: revision, bytes: bytes(String(i)), actor }));
      const to = `Busy ${i}.md`;
      await s.vault.move({ path, kind: "note", expected: revision, to, actor });
      path = to;
    }
    expect(await exit, output).toBe(0);
    expect(output).toContain("Backed up to");
    const clean = empty();
    await restoreBackup({ ...clean, from: join(s.to, readdirSync(s.to)[0]!) });
    // The files and the history agree exactly.
    expect(execFileSync("git", ["-c", "core.autocrlf=false", "status", "--porcelain"], { cwd: join(clean.vaults, "notes") }).toString()).toBe("?? Deep/loose.pdf\n");
    await s.vaults.close(); s.accounts.close();
  });

  it("holds the objects a repository borrows from another one", async () => {
    const s = await makeFull();
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, stdio: "pipe" });
    const source = join(s.outside, "source");
    mkdirSync(source);
    git(source, "init", "-q", "-b", "main"); writeFileSync(join(source, "Lent.md"), "lent\n"); git(source, "add", "-A"); git(source, "commit", "-qm", "one");
    git(s.outside, "clone", "-q", "--shared", source, "borrower");
    const { id } = await s.vaults.adopt(s.user.id, { place: { root: 0, path: "borrower" }, name: "Borrower", copy: false });
    const { folder } = await backUp(s.places);
    rmSync(source, { recursive: true });
    const clean = empty();
    expect((await restoreBackup({ ...clean, from: folder })).problems).toEqual([]);
    git(join(clean.vaults, "borrower"), "fsck", "--full");
    expect(id).toBeTruthy();
    await s.vaults.close(); s.accounts.close();
  });

  it("explains itself on the command line", () => {
    const { vaults, state } = empty();
    const run = (...args: string[]) => spawnSync(process.execPath, ["src/server/admin.ts", ...args], { env: { ...process.env, VAULT_ROOT: vaults, STATE_ROOT: state }, encoding: "utf8" });
    for (const args of [["backup"], ["backup", "x", "0"], ["backup", "x", "2", "3"], ["restore"], ["restore", "x", "1"]]) expect(run(...args)).toMatchObject({ status: 1, stderr: expect.stringContaining("Usage") });
    expect(run("backup", tmpdir())).toMatchObject({ status: 1, stderr: expect.stringContaining("nothing to back up") });
    expect(existsSync(state)).toBe(false);
  });
});

describe("packing", () => {
  it("packs small Git files and loses no version", async () => {
    const s = await makeFull();
    const before = await s.vault.history("Deep/er/Mixed.md");
    expect(await s.vault.pack()).toBe(false);
    expect(await s.vault.pack(0)).toBe(true);
    expect(await s.vault.git.text(["count-objects"])).toMatch(/^0 objects/);
    expect(await s.vault.history("Deep/er/Mixed.md")).toEqual(before);
    expect((await s.vault.version({ commit: s.first.commit, path: "Deep/er/Mixed.md" })).toString()).toBe(MIXED);
    await s.vaults.close(); s.accounts.close();
  });
});
