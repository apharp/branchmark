import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MANY } from "../../src/server/vault/outside.ts";
import { Vault } from "../../src/server/vault/vault.ts";
import { Vaults } from "../../src/server/vault/vaults.ts";
import { bytes, makeSite, makeVault } from "../helpers/vault.ts";

const actor = { kind: "web", name: "andy", userId: "u1" } as const;
const code = (value: string) => ({ code: value });
const FILES = { "P/a.md": "a\r\n", "P/b.md": "b\n", "P/map.png": "image", "c.md": "c\n" };

async function setup(files: Record<string, string> = FILES) {
  const v = makeVault(files);
  const vault = await Vault.open(v.root, v.state);
  let now = 0;
  const settle = async () => { await vault.recordOutside(now); return vault.recordOutside(now += 60_000); };
  return { ...v, vault, settle, remove: (path: string) => rmSync(join(v.root, path)), rename: (a: string, b: string) => renameSync(join(v.root, a), join(v.root, b)) };
}

describe("recording outside changes", () => {
  it("records settled edits and new notes, and unblocks them", async () => {
    const v = await setup();
    v.write("P/a.md", "\uFEFFoutside\r\n");
    v.write("New/[n]*.md", "new\n");
    v.write("P/map.png", "new image");
    v.write(":(top)odd.md", "odd name");
    expect(await v.vault.recordOutside(0)).toMatchObject({ commit: null });
    expect(await v.vault.recordOutside(9_999)).toMatchObject({ commit: null });
    expect((await v.vault.listOutside()).waiting).toHaveLength(4);
    const { recorded } = await v.vault.recordOutside(10_000);
    expect(recorded.map((c) => `${c.change} ${c.path}`).sort()).toEqual(["added :(top)odd.md", "added New/[n]*.md", "edited P/a.md", "edited P/map.png"]);
    expect(v.git("show", "HEAD:P/a.md")).toBe("\uFEFFoutside\r\n");
    expect(v.git("status", "--porcelain")).toBe("");
    expect(v.commits()).toBe(2);
    expect(await v.vault.recordOutside(99_999)).toMatchObject({ commit: null });

    const { entries } = await v.vault.history("P/a.md");
    expect(entries.map((e) => [e.action, e.source])).toEqual([["edited", "outside"], ["created", "external"]]);
    await v.vault.restoreVersion({ path: "P/a.md", expected: (await v.vault.read("P/a.md")).revision, version: entries[1]!, actor });
    expect(v.disk("P/a.md")).toBe(FILES["P/a.md"]);
  });

  it("waits again whenever the file changes", async () => {
    const v = await setup();
    for (const at of [0, 9_000, 18_000]) {
      v.write("c.md", `draft ${at}`);
      expect((await v.vault.recordOutside(at)).commit).toBeNull();
    }
    expect((await v.vault.recordOutside(28_000)).commit).not.toBeNull();
    expect(v.commits()).toBe(2);
  });

  it("leaves ignored, hidden, linked and other files alone", async () => {
    const v = await setup({ ...FILES, ".gitignore": "private/\n", ".obsidian/app.json": "{}" });
    v.write("private/secret.md", "secret");
    v.write("private/:(top)[x]*.md", "secret");
    v.write(".hidden/x.md", "x");
    v.write("P/keys.txt", "not a note");
    v.write("nested/.git/config", "");
    v.write("nested/x.md", "another repository");
    v.write(".obsidian/app.json", "{\"a\":1}");
    symlinkSync("c.md", join(v.root, "link.md"));
    v.remove("P/b.md");
    symlinkSync("../c.md", join(v.root, "P/b.md"));
    const { commit, held } = await v.settle();
    expect(commit).toBeNull();
    expect(held.map((c) => [c.path, c.reason]).sort()).toEqual([[".obsidian/app.json", "hidden"], ["P/b.md", "unsupported"]]);
    await expect(v.vault.acceptOutside({ changes: held.filter((c) => c.reason === "unsupported"), actor })).rejects.toMatchObject(code("REVISION_CONFLICT"));
  });

  it("recognizes renames, including capitals only, and keeps their history", async () => {
    const v = await setup();
    v.rename("P/a.md", "P/A.md");
    v.rename("c.md", "P/moved.md");
    const { recorded } = await v.settle();
    expect(recorded.map((c) => [c.from, c.path]).sort()).toEqual([["P/a.md", "P/A.md"], ["c.md", "P/moved.md"]]);
    expect(v.git("ls-files").trim().split("\n").sort()).toEqual(["P/A.md", "P/b.md", "P/map.png", "P/moved.md"]);
    expect((await v.vault.history("P/moved.md")).entries.map((e) => [e.action, e.path])).toEqual([["moved", "P/moved.md"], ["created", "c.md"]]);
    await v.vault.save({ path: "P/A.md", expected: (await v.vault.read("P/A.md")).revision, bytes: bytes("works"), actor });
  });

  it("does not guess when identical notes were renamed", async () => {
    const v = await setup({ "x.md": "same", "y.md": "same" });
    v.rename("x.md", "x2.md");
    v.rename("y.md", "y2.md");
    const { recorded, held } = await v.settle();
    expect(recorded.map((c) => c.change)).toEqual(["added", "added"]);
    expect(held.map((c) => c.path).sort()).toEqual(["x.md", "y.md"]);
  });

  it("pauses while another Git tool is partway through a merge", async () => {
    const v = await setup();
    v.write("c.md", "<<<<<<< conflict");
    writeFileSync(join(v.root, ".git/MERGE_HEAD"), "");
    expect((await v.settle()).commit).toBeNull();
    rmSync(join(v.root, ".git/MERGE_HEAD"));
    await v.settle();
    expect(v.commits()).toBe(2);
  });

  it("keeps changes staged elsewhere out of the commit", async () => {
    const v = await setup();
    v.write("staged.txt", "staged");
    v.git("add", "staged.txt");
    v.write("c.md", "outside");
    await v.settle();
    expect(v.git("show", "--format=", "--name-only", "HEAD").trim()).toBe("c.md");
    expect(v.git("status", "--porcelain").trim()).toBe("A  staged.txt");
  });
});

describe("changes that wait for a person", () => {
  it("holds deletions until they are accepted or undone", async () => {
    const v = await setup();
    v.remove("P/a.md");
    v.remove("P/b.md");
    const { commit, held } = await v.settle();
    expect(commit).toBeNull();
    expect(held.map((c) => [c.path, c.reason])).toEqual([["P/a.md", "deleted"], ["P/b.md", "deleted"]]);
    await v.vault.undoOutsideDeletion("P/a.md");
    expect(v.disk("P/a.md")).toBe(FILES["P/a.md"]);
    await v.vault.acceptOutside({ changes: [held[1]!], actor });
    expect(v.git("status", "--porcelain")).toBe("");
    expect((await v.vault.history("P/b.md")).entries[0]).toMatchObject({ action: "deleted", source: "outside", author: "andy", userId: "u1" });
    for (const path of ["P/a.md", "P/b.md", "../x.md", "P"]) await expect(v.vault.undoOutsideDeletion(path), path).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("puts back a file whose folder is gone, but never through a link", async () => {
    const v = await setup();
    rmSync(join(v.root, "P"), { recursive: true });
    await v.vault.undoOutsideDeletion("P/map.png");
    expect(v.disk("P/map.png")).toBe("image");
    rmSync(join(v.root, "P"), { recursive: true });
    symlinkSync(v.base, join(v.root, "P"));
    await expect(v.vault.undoOutsideDeletion("P/a.md")).rejects.toMatchObject(code("PATH_INVALID"));
    expect(existsSync(join(v.base, "a.md"))).toBe(false);
  });

  it("holds a large batch, and accepts only what was reviewed", async () => {
    const v = await setup();
    for (let i = 0; i <= MANY; i++) v.write(`Sync/${i}.md`, `${i}`);
    const { commit, held } = await v.settle();
    expect(commit).toBeNull();
    expect(held).toHaveLength(MANY + 1);
    expect(held.every((c) => c.reason === "many")).toBe(true);
    v.write("Sync/3.md", "changed after the review");
    await expect(v.vault.acceptOutside({ changes: held, actor })).rejects.toMatchObject(code("REVISION_CONFLICT"));
    await v.vault.acceptOutside({ changes: (await v.vault.listOutside()).held, actor });
    expect(v.git("status", "--porcelain")).toBe("");
    expect(v.commits()).toBe(2);
  });
});

describe.concurrent("killed while recording", () => {
  for (const step of ["objects", "journal", "ref", "index"])
    it(`after ${step}`, async () => {
      const v = await setup();
      v.write("c.md", "outside");
      const child = spawn(process.execPath, ["tests/helpers/crash-outside.ts", v.root, v.state, step], { stdio: "inherit" });
      expect((await once(child, "exit"))[1]).toBe("SIGKILL");
      const vault = await Vault.open(v.root, v.state);
      expect(readdirSync(join(v.state, "pending"))).toEqual([]);
      await vault.recordOutside(0);
      await vault.recordOutside(60_000);
      expect(v.disk("c.md")).toBe("outside");
      expect(v.commits()).toBe(2);
      expect(v.git("status", "--porcelain")).toBe("");
    });
});

it("watches every open vault, and one broken vault does not stop the others", async () => {
  const { accounts, vaults, root } = makeSite();
  const { id: userId } = await accounts.createUser("andy", "correct horse battery");
  const [bad, good] = [await vaults.create(userId, "Bad"), await vaults.create(userId, "Good")];
  await vaults.open({ userId }, bad.id, "read");
  const vault = await vaults.open({ userId }, good.id, "read");
  rmSync(join(root, bad.folder, ".git"), { recursive: true });
  writeFileSync(join(root, good.folder, "n.md"), "outside");
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  const failed: string[] = [];
  let passes = 0;
  clock.mockImplementation(() => start + passes * 11_000);
  const stop = vaults.watch(20, (id) => { failed.push(id); passes++; });
  try {
    await vi.waitFor(async () => expect((await vault.history("n.md")).entries).toMatchObject([{ action: "created", source: "outside" }]), { timeout: 20_000 });
  } finally { stop(); clock.mockRestore(); }
  expect(new Set(failed)).toEqual(new Set([bad.id]));
  accounts.close();
});

describe("a vault that does not look for outside edits", () => {
  it("records nothing by itself, never overwrites, and records again once turned on", async () => {
    const { accounts, vaults, root } = makeSite();
    const { id: userId } = await accounts.createUser("andy", "correct horse battery");
    const { id, folder } = await vaults.create(userId, "Quiet");
    const vault = await vaults.open({ userId }, id, "edit");
    const first = await vault.save({ path: "a.md", expected: null, bytes: bytes("one\n"), actor });
    await vaults.setOutside(userId, id, false);
    expect(accounts.vaultFor(userId, id).outside).toBe(false);
    writeFileSync(join(root, folder, "a.md"), "outside\n");
    for (const at of [0, 60_000]) expect(await vault.recordOutside(at)).toEqual({ commit: null, recorded: [], held: [] });
    // Neither the old nor the new revision gets past a change that nobody has accepted.
    const now = await vault.read("a.md");
    await expect(vault.save({ path: "a.md", expected: first.revision, bytes: bytes("mine\n"), actor })).rejects.toMatchObject(code("REVISION_CONFLICT"));
    await expect(vault.save({ path: "a.md", expected: now.revision, bytes: bytes("mine\n"), actor })).rejects.toMatchObject({ code: "REPO_DIRTY", message: expect.stringContaining("accept it in the web app") });
    const { waiting, held } = await vault.listOutside();
    expect([waiting, held.map((h) => [h.path, h.reason])]).toEqual([[], [["a.md", "off"]]]);
    await vault.acceptOutside({ changes: held, actor });
    await vault.save({ path: "a.md", expected: now.revision, bytes: bytes("mine\n"), actor });

    // The choice outlives a restart, and what changed meanwhile is recorded after turning it on.
    writeFileSync(join(root, folder, "b.md"), "new\n");
    await vaults.close();
    const again = new Vaults(accounts, root, join(root, "../state"));
    const reopened = await again.open({ userId }, id, "edit");
    await reopened.recordOutside(0);
    expect((await reopened.recordOutside(60_000)).commit).toBeNull();
    await again.setOutside(userId, id, true);
    await reopened.recordOutside(0);
    expect((await reopened.recordOutside(60_000)).recorded.map((c) => c.path)).toEqual(["b.md"]);
    await again.close(); accounts.close();
  });
});
