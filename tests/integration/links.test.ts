import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Kind } from "../../src/server/vault/paths.ts";
import { LINK_STEPS, Vault, type Step } from "../../src/server/vault/vault.ts";
import { PASSWORD, bytes, makeServer, makeVault, signIn } from "../helpers/vault.ts";

const actor = { kind: "web", name: "Owner" } as const;
async function setup(files: Record<string, string>, onStep?: (step: Step) => void) {
  const v = makeVault(files);
  const vault = await Vault.open(v.root, v.state, onStep);
  const revision = async (path: string, kind: Kind) => (kind === "note" ? (await vault.read(path)).revision : kind === "folder" ? (await vault.inspect(path)).revision : vault.fileRevision(path));
  return { ...v, vault,
    move: async (path: string, to: string, kind: Kind = "note") => vault.move({ path, to, kind, links: true, expected: await revision(path, kind), actor }),
    trash: async (path: string, kind: Kind = "note") => vault.trash({ path, kind, expected: await revision(path, kind), actor }),
    save: async (path: string, text: string, by: { kind: "web" | "mcp"; name: string } = actor) => vault.save({ path, expected: await vault.read(path).then((n) => n.revision, () => null), bytes: bytes(text), actor: by }) };
}
const tidy = (v: { root: string; state: string; git: (...a: string[]) => string }) => {
  expect(readdirSync(v.root, { recursive: true }).map(String).filter((f) => f.includes(".branchmark-"))).toEqual([]);
  expect(readdirSync(join(v.state, "pending"))).toEqual([]);
  expect(v.git("status", "--porcelain", "--untracked-files=no")).toBe("");
};

describe("links between notes", () => {
  it("lists backlinks and broken links, and keeps up with changes", async () => {
    const v = await setup({ "A.md": "x\n", "B.md": "one\n\nsee [[a#Part|that]] and [[A]]\n[[A]]\n", "F/C.md": "[md](../A.md) ![[lost.png]]\n", "D.md": "[[Nowhere]] [x](gone.md)\n" });
    expect(await v.vault.links.backlinks("A.md")).toEqual({ more: false, notes: [
      { path: "B.md", lines: [{ line: 3, text: "see [[a#Part|that]] and [[A]]" }, { line: 4, text: "[[A]]" }] },
      { path: "F/C.md", lines: [{ line: 1, text: "[md](../A.md) ![[lost.png]]" }] }] });
    const broken = async () => (await v.vault.links.broken()).links.map((l) => [l.path, l.target, l.line]);
    expect(await broken()).toEqual([["D.md", "Nowhere", 1], ["D.md", "gone.md", 1], ["F/C.md", "lost.png", 1]]);
    await v.save("Deep/Nowhere.md", "here\n");
    expect(await broken()).toEqual([["D.md", "gone.md", 1], ["F/C.md", "lost.png", 1]]);
    expect(await v.vault.links.resolve("D.md", ["Nowhere", "a", "no"])).toEqual({ Nowhere: "Deep/Nowhere.md", a: "A.md", no: null });
    expect((await v.vault.links.suggest("B.md", "no"))[0]).toEqual({ path: "Deep/Nowhere.md", text: "Nowhere" });
  });

  it("updates links on a move, and only the parts that must change", async () => {
    const v = await setup({
      "Old name.md": "[[#Top]] [self](Old%20name.md) [[Other]]\n", "Other.md": "back\n",
      "Wiki.md": "\uFEFF[[old name]]\r\n![[Old name#Top|label]] `[[Old name]]`\r\n| a |\r\n|---|\r\n| [[Old name\\|x]] |\r\n",
      "Sub/Md.md": '---\nup: "[[Old name]]"\n---\n[t](<../Old name.md#top> "Old name") and [[Other]]\n',
    });
    const { commit, links } = await v.move("Old name.md", "New/Fresh.md");
    expect(links).toEqual({ updated: expect.arrayContaining(["New/Fresh.md", "Sub/Md.md", "Wiki.md"]), left: [], pending: false });
    expect(v.disk("Wiki.md")).toBe("\uFEFF[[Fresh]]\r\n![[Fresh#Top|label]] `[[Old name]]`\r\n| a |\r\n|---|\r\n| [[Fresh\\|x]] |\r\n");
    expect(v.disk("Sub/Md.md")).toBe('---\nup: "[[Fresh]]"\n---\n[t](<../New/Fresh.md#top> "Old name") and [[Other]]\n');
    expect(v.disk("New/Fresh.md")).toBe("[[#Top]] [self](Fresh.md) [[Other]]\n");
    expect(v.commits()).toBe(3);
    expect(v.git("rev-parse", "HEAD~1").trim()).toBe(commit);
    expect((await v.vault.history("New/Fresh.md")).entries.map((e) => e.action)).toEqual(["links", "moved", "created"]);
    expect((await v.vault.links.broken()).links).toEqual([]);
    tidy(v);
  });

  it("protects links that the new name would take over, and writes paths where names clash", async () => {
    const v = await setup({ "k/Capt.md": "k\n", "Src.md": "[[Capt]] [[One]]\n", "One.md": "1\n", "x/Two.md": "2\n" });
    await v.move("x/Two.md", "Capt.md");
    expect(v.disk("Src.md")).toBe("[[k/Capt]] [[One]]\n");
    await v.move("One.md", "z/Capt.md");
    expect(v.disk("Src.md")).toBe("[[k/Capt]] [[z/Capt]]\n");
  });

  it("moves a folder, with links into it, out of it and inside it", async () => {
    const v = await setup({ "P/a.md": "[b](b.md) [out](../out.md) ![p](img/p.png)\n", "P/b.md": "[[P/a]]\n", "P/img/p.png": "png", "out.md": "[a](P/a.md) ![[p.png]] [folder](P/)\n" });
    await v.move("P", "Q/R", "folder");
    expect([v.disk("Q/R/a.md"), v.disk("Q/R/b.md"), v.disk("out.md")]).toEqual(["[b](b.md) [out](../../out.md) ![p](img/p.png)\n", "[[Q/R/a]]\n", "[a](Q/R/a.md) ![[p.png]] [folder](Q/R/)\n"]);
    await v.move("Q/R/img/p.png", "Q/R/img/q.png", "file");
    expect([v.disk("Q/R/a.md"), v.disk("out.md")]).toEqual(["[b](b.md) [out](../../out.md) ![p](img/q.png)\n", "[a](Q/R/a.md) ![[q.png]] [folder](Q/R/)\n"]);
  });

  it("leaves notes alone that Git does not hold as they are, and says so", async () => {
    const v = await setup({ "Old.md": "x\n", "In.md": "[[Old]]\n", "Dirty.md": "[[Old]]\n" });
    v.write("Dirty.md", "outside [[Old]]\n");
    v.write("Loose.md", "[[Old]]\n");
    expect(await v.vault.linkChanges("Old.md", "New.md")).toEqual({ notes: ["Dirty.md", "In.md", "Loose.md"], left: ["Dirty.md", "Loose.md"] });
    expect((await v.move("Old.md", "New.md")).links).toEqual({ updated: ["In.md"], left: ["Dirty.md", "Loose.md"], pending: false });
    expect([v.disk("Dirty.md"), v.disk("Loose.md")]).toEqual(["outside [[Old]]\n", "[[Old]]\n"]);
  });

  it("never writes over a note that another program changes at that moment", async () => {
    const ref: { act?: () => void } = {};
    const v = await setup({ "Old.md": "x\n", "A.md": "[[Old]]\n", "B.md": "[[Old]]\n" }, (step) => { if (step === "links file") { ref.act?.(); ref.act = undefined; } });
    ref.act = () => v.write("A.md", "raced [[Old]]\n");
    expect((await v.move("Old.md", "New.md")).links).toEqual({ updated: ["B.md"], left: ["A.md"], pending: false });
    expect([v.disk("A.md"), v.disk("B.md")]).toEqual(["raced [[Old]]\n", "[[New]]\n"]);
  });
});

describe.concurrent("killed while a move updates links", () => {
  for (const [step, nth] of [...LINK_STEPS.map((s) => [s, 1] as const), ["links file", 2] as const, ["journal", 1] as const, ["swap", 1] as const, ["index", 1] as const])
    it(`after ${step}, time ${nth}`, async () => {
      const v = makeVault({ "Old.md": "[me](Old.md)\n", "A.md": "[[Old]]\n", "B.md": "[[Old]]\n" });
      const child = spawn(process.execPath, ["tests/helpers/crash-links.ts", v.root, v.state, step, String(nth)], { stdio: "inherit" });
      expect((await once(child, "exit"))[1]).toBe("SIGKILL");
      await Vault.open(v.root, v.state);
      const moved = step !== "links journal" && step !== "journal";
      expect([v.disk("A.md"), v.disk("B.md")]).toEqual(moved ? ["[[New]]\n", "[[New]]\n"] : ["[[Old]]\n", "[[Old]]\n"]);
      expect(v.disk(moved ? "Sub/New.md" : "Old.md")).toBe(moved ? "[me](New.md)\n" : "[me](Old.md)\n");
      expect(v.commits()).toBe(moved ? 3 : 1);
      tidy(v);
    });
});

describe("recent changes", () => {
  it("lists every kind of change, a page at a time", async () => {
    const v = await setup({ "A.md": "a\n", "F/B.md": "[[A]]\n", ".hidden/x.md": "h\n" });
    await v.save("N.md", "new\n", { kind: "mcp", name: "Claude" });
    await v.move("A.md", "C.md");
    const { id } = await v.trash("F", "folder");
    await v.vault.restoreTrash({ id, actor });
    v.write(".hidden/x.md", "changed\n");
    v.git("commit", "-qam", "only hidden");
    const { entries, next } = await v.vault.recent({});
    expect(entries.map((e) => [e.operation, e.source, e.from, e.to, e.files])).toEqual([
      ["restored", "web", null, "F", [{ change: "added", path: "F/B.md", from: null }]],
      ["deleted", "web", "F", null, [{ change: "deleted", path: "F/B.md", from: null }]],
      ["links", "web", "A.md", "C.md", [{ change: "edited", path: "F/B.md", from: null }]],
      ["moved", "web", "A.md", "C.md", [{ change: "moved", path: "C.md", from: "A.md" }]],
      ["created", "mcp", null, null, [{ change: "added", path: "N.md", from: null }]],
      ["several", "external", null, null, [{ change: "added", path: "A.md", from: null }, { change: "added", path: "F/B.md", from: null }]]]);
    expect(entries[2]!.request).toBe(entries[3]!.request);
    expect(next).toBeNull();
    const pages: string[] = [];
    for (let before: string | undefined; ;) { const page = await v.vault.recent({ limit: 2, ...(before && { before }) }); pages.push(...page.entries.map((e) => e.commit)); if (!page.next) break; before = page.next; }
    expect(pages).toEqual(entries.map((e) => e.commit));
    expect((await v.vault.recent({ source: "mcp" })).entries.map((e) => e.files[0]!.path)).toEqual(["N.md"]);
    await expect(v.vault.recent({ before: "--all" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("undoes a move with its links, a deletion and a restore", async () => {
    const files = { "A.md": "a\n", "F/B.md": "[[A]]\n", "F/G/pic.png": "png" };
    const v = await setup(files);
    const same = () => { for (const [path, text] of Object.entries(files)) expect(v.disk(path)).toBe(text); };
    const moved = await v.move("A.md", "Deep/C.md");
    expect(await v.vault.undo({ commit: moved.commit!, actor })).toMatchObject({ path: "A.md" });
    same();
    const inTrash = await v.trash("F", "folder");
    await v.vault.undo({ commit: inTrash.commit!, actor });
    same();
    expect(await v.vault.listTrash()).toEqual([]);
    const emptied = await v.trash("F", "folder");
    await v.vault.emptyTrash({ ids: [emptied.id], actor });
    expect(await v.vault.listTrash()).toEqual([]);
    const back = await v.vault.undo({ commit: emptied.commit!, actor }); // from Git's own copy
    same();
    expect(await v.vault.undo({ commit: back.commit!, actor })).toMatchObject({ path: null });
    expect((await v.vault.listTrash()).map((t) => t.path)).toEqual(["F"]);
    await expect(v.vault.undo({ commit: moved.commit!, actor })).rejects.toMatchObject({ code: "NOT_FOUND" });
    tidy(v);
  });

  it("takes out one edit and keeps later ones, unless they overlap", async () => {
    const lines = (...l: string[]) => `${l.join("\n")}\n`;
    const v = await setup({ "A.md": lines("one", "2", "3", "4", "5", "six") });
    const first = await v.save("A.md", lines("ONE", "2", "3", "4", "5", "six"));
    const second = await v.save("A.md", lines("ONE", "2", "3", "4", "5", "SIX"));
    await v.vault.undo({ commit: first.commit, path: "A.md", actor });
    expect(v.disk("A.md")).toBe(lines("one", "2", "3", "4", "5", "SIX"));
    await expect(v.vault.undo({ commit: first.commit, path: "A.md", actor })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await v.save("A.md", lines("one", "2", "3", "4", "5", "6"));
    await expect(v.vault.undo({ commit: second.commit, path: "A.md", actor })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    await v.vault.undo({ commit: v.git("rev-parse", "HEAD").trim(), first: first.commit, path: "A.md", actor }); // several at once
    expect(v.disk("A.md")).toBe(lines("one", "2", "3", "4", "5", "six"));
    tidy(v);
  });

  it("removes an added note only while nobody changed it", async () => {
    const v = await setup({ "A.md": "a\n" });
    const added = await v.save("N.md", "new\n");
    await v.save("N.md", "newer\n");
    await expect(v.vault.undo({ commit: added.commit, path: "N.md", actor })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    const again = await v.save("M.md", "new\n");
    expect(await v.vault.undo({ commit: again.commit, path: "M.md", actor })).toMatchObject({ path: null });
    expect((await v.vault.listTrash()).map((t) => t.path)).toEqual(["M.md"]);
  });

  it("undoes what other programs did, one file at a time", async () => {
    const v = await setup({ "A.md": "a\n", "B.md": "a longer note\n", "C.md": "c\n" });
    v.git("mv", "B.md", "D.md");
    rmSync(join(v.root, "A.md"));
    v.write("C.md", "cc\n");
    v.git("add", "-A");
    v.git("commit", "-qm", "elsewhere");
    const commit = v.git("rev-parse", "HEAD").trim();
    await expect(v.vault.undo({ commit, actor })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    for (const path of ["A.md", "C.md", "D.md"]) await v.vault.undo({ commit, path, actor });
    expect([v.disk("A.md"), v.disk("B.md"), v.disk("C.md")]).toEqual(["a\n", "a longer note\n", "c\n"]);
    tidy(v);
  });
});

describe("emptying the trash", () => {
  it("removes only the listed items, says what is lost, and leaves the history alone", async () => {
    const v = await setup({ "F/A.md": "a\n", "K.md": "k\n" });
    v.write("F/loose.pdf", "only copy");
    mkdirSync(join(v.root, "F/Empty"));
    const folder = await v.trash("F", "folder");
    const kept = await v.trash("K.md");
    expect((await v.vault.listTrash()).find((t) => t.id === folder.id)).toMatchObject({ files: 2, lost: 1, only: ["F/loose.pdf"] });
    expect(await v.vault.emptyTrash({ ids: [folder.id, folder.id, crypto.randomUUID(), "../pending"], actor })).toEqual({ removed: 1 });
    expect((await v.vault.listTrash()).map((t) => t.id)).toEqual([kept.id]);
    expect(readdirSync(join(v.state, "trash"))).toEqual([kept.id]);
    expect(v.git("show", `${folder.commit}^:F/A.md`)).toBe("a\n");
    tidy(v);
  });

  it("is for the owner only, while members with edit access can undo and see links", async () => {
    const server = await makeServer();
    const andy = await server.accounts.createUser("andy", PASSWORD);
    await server.accounts.createUser("sam", PASSWORD);
    const { id } = await server.vaults.create(andy.id, "Notes");
    const [owner, sam] = [await signIn(server, "andy"), await signIn(server, "sam")];
    const at = `/vaults/${id}`;
    const made = await owner.call("POST", `${at}/notes`, { path: "A.md", content: "[[Missing]]\n" });
    expect((await sam.call("GET", `${at}/recent`)).status).toBe(404);
    server.accounts.share(andy.id, id, "sam", "read");
    expect((await sam.call("GET", `${at}/links/broken`)).body.links).toMatchObject([{ path: "A.md", target: "Missing" }]);
    expect((await sam.call("POST", `${at}/links/resolve`, { from: "A.md", targets: ["A", "__proto__"] })).body.paths.A).toBe("A.md");
    expect((await sam.call("POST", `${at}/recent/undo`, { commit: made.body.commit, path: "A.md" })).status).toBe(403);
    server.accounts.share(andy.id, id, "sam", "edit");
    const moved = await sam.call("POST", `${at}/move`, { path: "A.md", kind: "note", expected: made.body.revision, to: "B.md" });
    expect(moved.body.links).toEqual({ updated: [], left: [], pending: false });
    expect((await sam.call("POST", `${at}/recent/undo`, { commit: moved.body.commit })).body.path).toBe("A.md");
    expect((await sam.call("POST", `${at}/recent/undo`, { commit: made.body.commit, path: "A.md" })).body.path).toBeNull();
    const { items } = (await sam.call("GET", `${at}/trash`)).body;
    expect((await sam.call("POST", `${at}/trash/empty`, { ids: [items[0].id] })).status).toBe(403);
    expect((await owner.call("POST", `${at}/trash/empty`, { ids: [] })).status).toBe(400);
    expect((await owner.call("POST", `${at}/trash/empty`, { ids: [items[0].id] })).body).toEqual({ removed: 1 });
    expect(server.errors).toEqual([]);
    await server.close();
  });
});
