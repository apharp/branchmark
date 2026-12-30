import { spawn } from "node:child_process";
import { once } from "node:events";
import { chownSync, existsSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STEPS, Vault, revisionOf } from "../../src/server/vault/vault.ts";
import { bytes, makeVault } from "../helpers/vault.ts";

const NOTE = "Projects/Story Bible.md";
const actor = { kind: "web", name: "Owner" } as const;
const strays = (dir: string) => readdirSync(dir, { recursive: true }).filter((f) => String(f).includes(".branchmark-"));

describe("saving", () => {
  it("commits exactly the edited note with exact bytes", async () => {
    const v = makeVault({ [NOTE]: "# Story\n", "other.md": "x\n" });
    const vault = await Vault.open(v.root, v.state);
    v.write("other.md", "changed elsewhere\n");
    v.write("staged.md", "staged elsewhere\n");
    v.git("add", "staged.md");
    const next = "\uFEFF# Story\r\nmixed\nlines\r\n";
    const result = await vault.save({ path: NOTE, expected: (await vault.read(NOTE)).revision, bytes: bytes(next), actor });
    expect(v.disk(NOTE)).toBe(next);
    expect(v.git("show", `HEAD:${NOTE}`)).toBe(next);
    expect(v.git("rev-parse", "HEAD").trim()).toBe(result.commit);
    expect(v.git("show", "--format=", "--name-only", "HEAD").trim()).toBe(NOTE);
    expect(v.git("status", "--porcelain").trimEnd().split("\n")).toEqual([" M other.md", "A  staged.md"]);
    expect(v.git("fsck", "--strict")).toBe("");
  });

  it("creates notes without overwriting, and skips unchanged saves", async () => {
    const v = makeVault();
    const vault = await Vault.open(v.root, v.state);
    const made = await vault.save({ path: "New, folder/Ünï 🙂.md", expected: null, bytes: bytes("hi"), actor });
    await expect(vault.save({ path: "New, folder/Ünï 🙂.md", expected: null, bytes: bytes("no"), actor })).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
    const same = await vault.save({ path: "New, folder/Ünï 🙂.md", expected: made.revision, bytes: bytes("hi"), actor });
    expect(same.changed).toBe(false);
    expect(v.commits()).toBe(2);
  });

  it("rejects stale revisions and unreviewed outside changes", async () => {
    const v = makeVault();
    const vault = await Vault.open(v.root, v.state);
    const { revision } = await vault.read(NOTE);
    await vault.save({ path: NOTE, expected: revision, bytes: bytes("B"), actor });
    await expect(vault.save({ path: NOTE, expected: revision, bytes: bytes("A"), actor })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    v.write(NOTE, "outside");
    await expect(vault.save({ path: NOTE, expected: revisionOf(bytes("outside")), bytes: bytes("C"), actor })).rejects.toMatchObject({ code: "REPO_DIRTY" });
    expect(v.disk(NOTE)).toBe("outside");
    expect(v.commits()).toBe(2);
  });

  it("notices an outside edit made during a save and stays usable", async () => {
    const v = makeVault();
    let race = true;
    const vault = await Vault.open(v.root, v.state, (step) => { if (step === "temp" && race) v.write(NOTE, "raced"); });
    const { revision } = await vault.read(NOTE);
    await expect(vault.save({ path: NOTE, expected: revision, bytes: bytes("mine"), actor })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    race = false;
    expect(v.disk(NOTE)).toBe("raced");
    expect(strays(v.root)).toEqual([]);
    await vault.save({ path: "ok.md", expected: null, bytes: bytes("ok"), actor });
    expect(v.commits()).toBe(2);
  });

  it("T14: simultaneous saves make separate commits", async () => {
    const v = makeVault();
    const vault = await Vault.open(v.root, v.state);
    await Promise.all(["a.md", "b.md", "c.md"].map((path) => vault.save({ path, expected: null, bytes: bytes(path), actor })));
    const files = v.git("log", "-3", "--format=", "--name-only").trim().split("\n");
    expect(files.sort()).toEqual(["a.md", "b.md", "c.md"]);
  });

  it("rejects unsafe paths", async () => {
    const v = makeVault();
    symlinkSync(v.base, join(v.root, "out"));
    const vault = await Vault.open(v.root, v.state);
    for (const path of ["../x.md", "/x.md", ".git/x.md", "a/../x.md", "a//x.md", "x\0.md", "a\\x.md", "out/x.md", "x.txt", "", `${NOTE}/child.md`])
      await expect(vault.save({ path, expected: null, bytes: bytes("x"), actor }), path).rejects.toMatchObject({ code: "PATH_INVALID" });
  });
});

describe.concurrent("T09, T17: killed mid-save", () => {
  for (const kind of ["edit", "create"] as const)
    for (const step of STEPS)
      it(`${kind}, killed after ${step}`, async () => {
        const v = makeVault();
        const path = kind === "edit" ? NOTE : "New.md";
        const old = kind === "edit" ? v.disk(NOTE) : null;
        const expected = old === null ? "" : revisionOf(bytes(old));
        const child = spawn(process.execPath, ["tests/helpers/crash.ts", v.root, v.state, step, path, expected, "new text"], { stdio: "inherit" });
        const [, signal] = await once(child, "exit");
        expect(signal).toBe("SIGKILL");

        const vault = await Vault.open(v.root, v.state);
        const saved = ["swap", "ref", "index"].includes(step);
        expect(existsSync(join(v.root, path)) ? v.disk(path) : null).toBe(saved ? "new text" : old);
        expect(v.commits()).toBe(saved ? 2 : 1);
        expect(v.git("status", "--porcelain")).toBe("");
        expect(strays(v.root)).toEqual([]);
        expect(readdirSync(join(v.state, "pending"))).toEqual([]);

        if (!saved) await vault.save({ path, expected: expected || null, bytes: bytes("new text"), actor });
        expect(v.commits()).toBe(2);
        await Vault.open(v.root, v.state);
        expect(v.commits()).toBe(2);
      });
});

describe("T22: hostile repositories", () => {
  it("never runs hooks or filters from tracked attributes", async () => {
    const v = makeVault({ [NOTE]: "# Story\n", ".gitattributes": "*.md text eol=lf filter=evil\n" });
    const flag = join(v.base, "ran");
    for (const hook of ["pre-commit", "post-commit", "reference-transaction", "post-index-change"])
      writeFileSync(join(v.root, ".git/hooks", hook), `#!/bin/sh\ntouch '${flag}'\n`, { mode: 0o755 });
    const vault = await Vault.open(v.root, v.state);
    // Set after the startup check, to prove the second layer works alone.
    v.git("config", "filter.evil.clean", `touch '${flag}'; cat`);
    v.git("config", "core.fsmonitor", `touch '${flag}'`);
    let revision = (await vault.read(NOTE)).revision;
    for (let i = 0; i < 5; i++) ({ revision } = await vault.save({ path: NOTE, expected: revision, bytes: bytes(`v${i}\r\n`), actor }));
    expect(existsSync(flag)).toBe(false);
    await expect(Vault.open(v.root, v.state)).rejects.toMatchObject({ code: "REPO_UNSAFE" });
  });

  it("refuses private attributes, config includes and parent repositories", async () => {
    const a = makeVault();
    writeFileSync(join(a.root, ".git/info/attributes"), "*.md filter=x\n");
    await expect(Vault.open(a.root, a.state)).rejects.toMatchObject({ code: "REPO_UNSAFE" });
    const b = makeVault();
    b.git("config", "include.path", "/tmp/x");
    await expect(Vault.open(b.root, b.state)).rejects.toMatchObject({ code: "REPO_UNSAFE" });
    const c = makeVault();
    await expect(Vault.open(join(c.root, "Projects"), c.state)).rejects.toMatchObject({ code: "REPO_UNSAFE" });
  });

  it.runIf(process.getuid?.() === 0)("T23: works when another user owns the vault", async () => {
    const v = makeVault();
    for (const f of [v.root, join(v.root, ".git")]) chownSync(f, 12345, 12345);
    expect(() => v.git("status")).toThrow(/dubious ownership/);
    const vault = await Vault.open(v.root, v.state);
    await vault.save({ path: "a.md", expected: null, bytes: bytes("a"), actor });
  });
});
