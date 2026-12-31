import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Kind } from "../../src/server/vault/paths.ts";
import { ITEM_STEPS, Vault, type Step } from "../../src/server/vault/vault.ts";
import { bytes, makeVault } from "../helpers/vault.ts";

const actor = { kind: "web", name: "Owner" } as const;
const FILES = { "Projects/Story.md": "# Story\r\nmixed\n", "Projects/Deep/er/Note [1]*.md": "\uFEFFdeep\n", "Projects/map.png": "tracked image", "other.md": "x\n" };
const code = (value: string) => ({ code: value });

/** A vault whose Projects folder also holds an ignored file, a link and an empty folder. */
async function setup(onStep?: (step: Step) => void) {
  const v = makeVault({ ...FILES, ".gitignore": "*.log\n" });
  v.write("Projects/draft.log", "ignored by Git");
  v.write("Projects/Deep/loose.pdf", "never added");
  chmodSync(join(v.root, "Projects/Deep/loose.pdf"), 0o600);
  symlinkSync("../other.md", join(v.root, "Projects/link"));
  mkdirSync(join(v.root, "Projects/Empty/Inner"), { recursive: true });
  const vault = await Vault.open(v.root, v.state, onStep);
  const revision = async (path: string, kind: Kind) => (kind === "note" ? await vault.read(path) : await vault.inspect(path)).revision;
  return { ...v, vault, revision,
    trash: async (path: string, kind: Kind) => vault.trash({ path, kind, expected: await revision(path, kind), actor }),
    move: async (path: string, to: string, kind: Kind) => vault.move({ path, to, kind, expected: await revision(path, kind), actor }) };
}

/** Every path below a folder with its content, so two states can be compared exactly. */
function look(root: string, top = "") {
  const seen: Record<string, string> = {};
  for (const name of readdirSync(join(root, top), { recursive: true }).map(String).sort()) {
    if (name === ".git" || name.startsWith(".git/")) continue;
    const file = join(root, top, name);
    const stat = lstatSync(file);
    seen[name] = stat.isDirectory() ? "folder" : stat.isSymbolicLink() ? `-> ${readlinkSync(file)}` : `${(stat.mode & 0o777).toString(8)} ${readFileSync(file, "utf8")}`;
  }
  return seen;
}
const tidy = (v: { root: string; state: string; git: (...a: string[]) => string }) => {
  expect(Object.keys(look(v.root)).filter((f) => f.includes(".branchmark-"))).toEqual([]);
  expect(readdirSync(join(v.state, "pending"))).toEqual([]);
  expect(readdirSync(join(v.state, "trash")).filter((f) => f.endsWith(".part"))).toEqual([]);
  expect(v.git("fsck", "--strict", "--no-dangling")).toBe(""); // cancelled commits stay unused
};
/** Tracked files must match the last commit in both the index and on disk. */
const clean = (git: (...a: string[]) => string) => expect(git("status", "--porcelain", "--untracked-files=no")).toBe("");

describe("folders", () => {
  it("lists only what is directly inside, folders and notes apart", async () => {
    const { vault, write } = await setup();
    write("Projects/Note 10.md", "");
    write("Projects/Note 2.MD", "");
    expect(await vault.list("")).toEqual({ folders: ["Projects"], notes: ["other.md"], files: [] });
    expect(await vault.list("Projects")).toEqual({ folders: ["Deep", "Empty"], notes: ["Note 2.MD", "Note 10.md", "Story.md"], files: ["map.png"] });
    await expect(vault.list("Missing")).rejects.toMatchObject(code("NOT_FOUND"));
    for (const path of ["..", ".git", "/", "Projects/", "other.md"]) await expect(vault.list(path), path).rejects.toMatchObject(code("PATH_INVALID"));
  });

  it("creates nested folders without a commit and refuses look-alike names", async () => {
    const { vault, commits, root } = await setup();
    await vault.createFolder("Ünï/One/Two");
    expect(lstatSync(join(root, "Ünï/One/Two")).isDirectory()).toBe(true);
    expect(commits()).toBe(1);
    for (const path of ["Projects", "projects", "PROJECTS/New", "Projects/deep", "U\u0308nï"])
      await expect(vault.createFolder(path), path).rejects.toMatchObject(code("ALREADY_EXISTS"));
    for (const path of ["other.md/x", "a/../b", ".hidden", "Notes.md", "Projects/link/x"])
      await expect(vault.createFolder(path), path).rejects.toMatchObject(code("PATH_INVALID"));
    await expect(vault.save({ path: "projects/Story.md", expected: null, bytes: bytes("x"), actor })).rejects.toMatchObject(code("ALREADY_EXISTS"));
    await expect(vault.read("projects/story.md")).rejects.toMatchObject(code("NOT_FOUND"));
  });
});

describe("moving", () => {
  it("moves a folder with everything in it as one commit", async () => {
    const { vault, root, move, git, commits, ...v } = await setup();
    const before = look(root, "Projects");
    v.write("staged.md", "staged elsewhere\n");
    git("add", "staged.md");
    const { commit } = await move("Projects", "Archive/2026/Projects", "folder");
    expect(look(root, "Archive/2026/Projects")).toEqual(before);
    expect(existsSync(join(root, "Projects"))).toBe(false);
    expect(commits()).toBe(2);
    expect(git("rev-parse", "HEAD").trim()).toBe(commit);
    expect(git("show", "--format=", "--name-status", "-M", "HEAD").trim().split("\n").every((l) => l.startsWith("R100"))).toBe(true);
    expect(git("status", "--porcelain", "--untracked-files=no").trim()).toBe("A  staged.md");
    tidy({ root, git, ...v });
  });

  it("renames a note or folder when only the capitals change", async () => {
    const { vault, move, git, root } = await setup();
    await move("Projects/Story.md", "Projects/STORY.md", "note");
    await move("Projects", "projects", "folder");
    expect((await vault.list("")).folders).toEqual(["projects"]);
    expect((await vault.list("projects")).notes).toEqual(["STORY.md"]);
    expect(git("ls-files").split("\n")).toContain("projects/STORY.md");
    expect(readFileSync(join(root, "projects/STORY.md"), "utf8")).toBe(FILES["Projects/Story.md"]);
  });

  it("never replaces anything, and refuses stale or unsafe moves", async () => {
    const { vault, move, commits, write, root, revision } = await setup();
    await vault.createFolder("Taken");
    const before = look(root);
    await expect(move("Projects", "Taken", "folder")).rejects.toMatchObject(code("ALREADY_EXISTS"));
    await expect(move("Projects/Story.md", "other.md", "note")).rejects.toMatchObject(code("ALREADY_EXISTS"));
    await expect(move("Projects/Story.md", "OTHER.md", "note")).rejects.toMatchObject(code("ALREADY_EXISTS"));
    await expect(move("Projects", "Projects/Deep/Projects", "folder")).rejects.toMatchObject(code("PATH_INVALID"));
    await expect(move("Projects/Story.md", "Projects/Story.txt", "note")).rejects.toMatchObject(code("PATH_INVALID"));
    await expect(move("Projects/Story.md", "../Story.md", "note")).rejects.toMatchObject(code("PATH_INVALID"));
    expect(look(root)).toEqual(before);
    const expected = await revision("Projects", "folder");
    write("Projects/draft.log", "changed");
    await expect(vault.move({ path: "Projects", to: "New", kind: "folder", expected, actor })).rejects.toMatchObject(code("REVISION_CONFLICT"));
    write("Projects/Story.md", "changed outside");
    await expect(move("Projects", "New", "folder")).rejects.toMatchObject({ code: "REPO_DIRTY", details: { paths: ["Projects/Story.md"] } });
    expect(commits()).toBe(1);
  });

  it("moves items Git does not track without a commit", async () => {
    const { move, commits, root } = await setup();
    expect(await move("Projects/Empty", "Empty", "folder")).toEqual({ path: "Empty", commit: null });
    expect(existsSync(join(root, "Empty/Inner"))).toBe(true);
    expect(commits()).toBe(1);
  });

  it("refuses folders that hold another repository", async () => {
    const { vault, write } = await setup();
    write("Projects/nested/.git/config", "");
    await expect(vault.inspect("Projects")).rejects.toMatchObject(code("PRECONDITION_FAILED"));
  });
});

describe("trash", () => {
  it("T20: restores a folder exactly, including files Git does not track", async () => {
    const { vault, trash, root, git, commits, ...v } = await setup();
    const before = look(root);
    const preview = await vault.inspect("Projects");
    expect(preview).toMatchObject({ notes: 2, folders: 4, others: ["Deep/loose.pdf", "draft.log", "link", "map.png"], untracked: ["Deep/loose.pdf", "draft.log", "link"] });
    const { id, commit } = await trash("Projects", "folder");
    expect(existsSync(join(root, "Projects"))).toBe(false);
    expect(git("show", "--format=", "--name-only", commit!).trim().split("\n")).toHaveLength(3);
    clean(git);
    await vault.save({ path: "newer.md", expected: null, bytes: bytes("newer"), actor });

    const again = await Vault.open(root, v.state); // the trash survives a restart
    expect(await again.listTrash()).toEqual([expect.objectContaining({ id, path: "Projects", kind: "folder", deletedBy: "Owner", files: 6 })]);
    await again.restoreTrash({ id, actor });
    expect(look(root)).toEqual({ ...before, "newer.md": "644 newer" });
    expect(await again.listTrash()).toEqual([]);
    expect(commits()).toBe(4);
    clean(git);
    tidy({ root, git, ...v });
    await expect(again.restoreTrash({ id, actor })).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(again.restoreTrash({ id: "../pending", actor })).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("restores tracked notes and notes Git never saw, but not over something new", async () => {
    const { vault, trash, write, root, commits } = await setup();
    write("Projects/untracked.md", "only copy");
    const a = await trash("Projects/Story.md", "note");
    const b = await trash("Projects/untracked.md", "note");
    expect(b.commit).toBeNull();
    await vault.save({ path: "Projects/Story.md", expected: null, bytes: bytes("replacement"), actor });
    await expect(vault.restoreTrash({ id: a.id, actor })).rejects.toMatchObject(code("ALREADY_EXISTS"));
    expect((await vault.listTrash()).map((i) => i.id)).toEqual([b.id, a.id]);
    await trash("Projects", "folder");
    await vault.restoreTrash({ id: a.id, actor }); // its folder is made again
    await vault.restoreTrash({ id: b.id, actor });
    expect(readFileSync(join(root, "Projects/Story.md"), "utf8")).toBe(FILES["Projects/Story.md"]);
    expect(readFileSync(join(root, "Projects/untracked.md"), "utf8")).toBe("only copy");
    expect(commits()).toBe(5);
  });

  it("puts a folder back when something inside changes during deletion", async () => {
    const ref: { act?: () => void } = {};
    const v = await setup((step) => { if (step === "journal") ref.act?.(); });
    ref.act = () => v.write("Projects/Story.md", "raced");
    await expect(v.trash("Projects", "folder")).rejects.toMatchObject(code("REVISION_CONFLICT"));
    ref.act = undefined;
    expect(v.disk("Projects/Story.md")).toBe("raced");
    expect(v.disk("Projects/draft.log")).toBe("ignored by Git");
    expect(await v.vault.listTrash()).toEqual([]);
    expect(v.commits()).toBe(1);
    tidy(v);
  });

  it("does not replace a note that appears during a move", async () => {
    const ref: { act?: () => void } = {};
    const v = await setup((step) => { if (step === "journal") ref.act?.(); });
    ref.act = () => v.write("new.md", "someone else's");
    await expect(v.move("other.md", "new.md", "note")).rejects.toMatchObject(code("ALREADY_EXISTS"));
    ref.act = undefined;
    expect([v.disk("new.md"), v.disk("other.md")]).toEqual(["someone else's", "x\n"]);
    expect(v.commits()).toBe(1);
    tidy(v);
  });
});

describe("history", () => {
  it("T15: follows a note through moves and restores exact old bytes as a new commit", async () => {
    const { vault, move, root, commits } = await setup();
    const path = "Archive/Projects/Tale.md";
    const original = await vault.read("Projects/Story.md");
    await vault.save({ path: "Projects/Story.md", expected: original.revision, bytes: bytes("# Story\nsecond\n"), actor: { ...actor, userId: "u1" } });
    await move("Projects/Story.md", "Projects/Tale.md", "note");
    await move("Projects", "Archive/Projects", "folder");
    await vault.save({ path, expected: (await vault.read(path)).revision, bytes: bytes("third\n"), actor: { kind: "mcp", name: "Claude" } });
    await vault.save({ path: "Projects/Tale.md", expected: null, bytes: bytes("unrelated\n"), actor });

    const { entries, more } = await vault.history(path);
    expect(more).toBe(false);
    expect(entries.map((e) => [e.action, e.path, e.source])).toEqual([
      ["edited", path, "mcp"], ["moved", path, "web"], ["moved", "Projects/Tale.md", "web"],
      ["edited", "Projects/Story.md", "web"], ["created", "Projects/Story.md", "external"]]);
    expect(entries[3]!.userId).toBe("u1");
    expect(entries[1]!.previous!.path).toBe("Projects/Tale.md");
    expect(await vault.history(path, 2)).toEqual({ entries: entries.slice(0, 2), more: true });
    expect((await vault.history("Projects/Tale.md")).entries.map((e) => e.action)).toEqual(["created"]);

    const change = await vault.compare(entries[0]!.previous, entries[0]!);
    expect(change.patch).toContain("-# Story\n-second\n+third\n");
    const first = entries.at(-1)!;
    expect((await vault.compare(first, { current: path })).patch).toContain("-# Story\r\n-mixed\n+third\n");
    expect((await vault.compare(null, first)).patch).toContain("+# Story\r\n+mixed\n");

    const expected = (await vault.read(path)).revision;
    await expect(vault.restoreVersion({ path, expected: original.revision, version: first, actor })).rejects.toMatchObject(code("REVISION_CONFLICT"));
    const count = commits();
    const restored = await vault.restoreVersion({ path, expected, version: first, actor });
    expect(restored.revision).toBe(original.revision);
    expect(readFileSync(join(root, path), "utf8")).toBe(FILES["Projects/Story.md"]);
    expect(commits()).toBe(count + 1);
    const [latest] = (await vault.history(path)).entries;
    expect(latest).toMatchObject({ action: "restored", summary: `web: restore ${path} from ${first.commit.slice(0, 7)}` });
  });

  it("recovers a note deleted outside Branchmark, and finds outside renames", async () => {
    const { vault, git, root } = await setup();
    git("mv", "other.md", "renamed.md");
    git("commit", "-qm", "outside rename");
    expect((await vault.history("renamed.md")).entries).toMatchObject([{ action: "moved", guessed: true, source: "external" }, { action: "created", path: "other.md" }]);
    git("rm", "-q", "renamed.md");
    git("commit", "-qm", "outside delete");
    const [gone] = (await vault.history("renamed.md")).entries;
    expect(gone!.action).toBe("deleted");
    await vault.restoreVersion({ path: "renamed.md", expected: null, version: gone!.previous!, actor });
    expect(readFileSync(join(root, "renamed.md"), "utf8")).toBe("x\n");
  });

  it("does not trust move records that the content contradicts", async () => {
    const { vault, git, write } = await setup();
    write("fake.md", "mine\n");
    git("add", "fake.md");
    git("commit", "-qm", 'x\n\nBranchmark-Operation: move\nBranchmark-From: "other.md"\nBranchmark-To: "fake.md"\n');
    expect((await vault.history("fake.md")).entries.map((e) => e.action)).toEqual(["created"]);
  });

  it("serves only notes from the vault's own history", async () => {
    const { vault, git } = await setup();
    const commit = git("rev-parse", "HEAD").trim();
    const orphan = git("commit-tree", "HEAD^{tree}", "-m", "elsewhere").trim();
    await expect(vault.version({ commit: orphan, path: "other.md" })).rejects.toMatchObject(code("NOT_FOUND"));
    for (const bad of ["HEAD", "--help", "0".repeat(40)]) await expect(vault.version({ commit: bad, path: "other.md" }), bad).rejects.toMatchObject(code("NOT_FOUND"));
    for (const path of [".gitignore", "Projects/map.png", "../x.md"]) await expect(vault.version({ commit, path }), path).rejects.toMatchObject(code("PATH_INVALID"));
    await expect(vault.version({ commit, path: "none.md" })).rejects.toMatchObject(code("NOT_FOUND"));
  });
});

describe.concurrent("T09, T17: killed during a move, trash or restore", () => {
  const crash = async (v: { root: string; state: string }, step: string, action: string, kind: Kind, path: string) => {
    const child = spawn(process.execPath, ["tests/helpers/crash-item.ts", v.root, v.state, step, action, kind, path], { stdio: "inherit" });
    const [, signal] = await once(child, "exit");
    expect(signal).toBe("SIGKILL");
  };
  for (const [kind, path] of [["note", "Projects/Story.md"], ["folder", "Projects"], ["folder", "Projects/Empty"]] as const)
    for (const action of ["move", "trash", "restore"] as const)
      for (const step of ITEM_STEPS) {
        if (step === "temp" && action !== "restore") continue;
        if (step === "link" && (kind === "folder" || action === "trash")) continue;
        if (step === "kept" && action === "move") continue;
        it(`${action} ${path}, killed after ${step}`, async () => {
          const v = await setup();
          const full = look(v.root);
          if (action === "restore") await v.trash(path, kind);
          const start = { look: look(v.root), commits: v.commits() };
          await crash(v, step, action, kind, path);

          const vault = await Vault.open(v.root, v.state);
          const done = !["objects", "journal", "temp"].includes(step);
          const commit = done && path !== "Projects/Empty" ? 1 : 0;
          expect(v.commits()).toBe(start.commits + commit);
          expect((await vault.listTrash()).length).toBe((action === "restore") === done ? 0 : action === "move" ? 0 : 1);
          clean(v.git);
          tidy(v);
          if (!done) expect(withoutEmpty(look(v.root), "Archive")).toEqual(start.look);
          else if (action === "restore") expect(look(v.root)).toEqual(full);
          else {
            expect(existsSync(join(v.root, path))).toBe(false);
            // Undo it, to prove that nothing was lost.
            if (action === "trash") await vault.restoreTrash({ id: (await vault.listTrash())[0]!.id, actor });
            else renameSync(join(v.root, "Archive", path), join(v.root, path));
            expect(withoutEmpty(look(v.root), "Archive")).toEqual(full);
          }
        });
      }

  it("keeps an outside edit made between the crash and the restart", async () => {
    const v = await setup();
    await crash(v, "swap", "trash", "folder", "Projects");
    const hidden = readdirSync(v.root).find((f) => f.startsWith(".branchmark-"))!;
    writeFileSync(join(v.root, hidden, "Story.md"), "late edit");
    const vault = await Vault.open(v.root, v.state);
    expect(v.disk("Projects/Story.md")).toBe("late edit");
    expect(await vault.listTrash()).toEqual([]);
    expect(v.commits()).toBe(1);
  });

  it("keeps the last copies when the hidden folder is removed before the restart", async () => {
    const v = await setup();
    await crash(v, "swap", "trash", "folder", "Projects");
    rmSync(join(v.root, readdirSync(v.root).find((f) => f.startsWith(".branchmark-"))!), { recursive: true });
    const vault = await Vault.open(v.root, v.state);
    await vault.restoreTrash({ id: (await vault.listTrash())[0]!.id, actor });
    expect(v.disk("Projects/draft.log")).toBe("ignored by Git");
    expect(v.disk("Projects/Story.md")).toBe(FILES["Projects/Story.md"]);
  });
});

/** A cancelled or undone move may leave the empty folders it made for the destination. */
function withoutEmpty(seen: Record<string, string>, top: string) {
  return Object.fromEntries(Object.entries(seen).filter(([k, kind]) => !(kind === "folder" && (k === top || k.startsWith(`${top}/`)))));
}
