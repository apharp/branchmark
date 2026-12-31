import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Vault } from "../../src/server/vault/vault.ts";
import { ORIGIN, PASSWORD, makeServer, makeSite } from "../helpers/vault.ts";

type Site = ReturnType<typeof makeSite>;
let site: Site;
let andy: string;
beforeEach(async () => { site = makeSite(); andy = (await site.accounts.createUser("andy", PASSWORD)).id; });
afterEach(async () => { await site.vaults.close(); site.accounts.close(); });

const NOTES = { "Home.md": "\uFEFF# Home\r\nmixed\nends\r\n", "a/b/c/d/e/f/Deep note.md": "deep", "a/Ünïcode – “q”.md": "x", "\"odd.md": "quoted", ".obsidian/app.json": "{}", "pic.png": "png", "a/Home.md": "" };
function fill(folder: string, files: Record<string, string> = NOTES) {
  const top = join(site.outside, folder);
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(top, path)), { recursive: true }); writeFileSync(join(top, path), text); }
  return top;
}
/** Every file outside `.git`, with its content, times and mode. */
const state = (top: string) => readdirSync(top, { recursive: true, encoding: "utf8" }).filter((p) => !/(^|\/)\.git(\/|$)/.test(p)).sort().map((p) => {
  const s = statSync(join(top, p));
  return [p, s.mode, ...(s.isFile() ? [s.mtimeMs, readFileSync(join(top, p), "latin1")] : [])];
});
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString();
const open = (path: string, copy: boolean) => site.vaults.adopt(andy, { place: { root: 0, path }, name: "My notes", copy });

describe("opening an existing folder", () => {
  it("previews without changing anything, then works on a copy and leaves the original alone", async () => {
    const top = fill("Notes");
    mkdirSync(join(top, "Empty"));
    symlinkSync("/etc", join(top, "link"));
    const before = state(join(top, "a"));
    expect(await site.vaults.browse(andy, { root: 0, path: "" })).toEqual({ places: ["outside"], folders: ["Notes"], notes: 0 });
    expect(await site.vaults.preview(andy, { root: 0, path: "Notes" })).toMatchObject({ name: "Notes", notes: 5, folders: 7, others: 1, links: 1, history: false, inPlace: [], copy: [] });
    expect(existsSync(join(top, ".git"))).toBe(false);

    const made = await open("Notes", true);
    expect(existsSync(join(top, ".git"))).toBe(false);
    expect(state(join(top, "a"))).toEqual(before);
    const copy = join(site.root, made.folder);
    expect(readFileSync(join(copy, "Home.md"), "utf8")).toBe(NOTES["Home.md"]);
    expect(existsSync(join(copy, ".obsidian/app.json"))).toBe(true);
    expect(existsSync(join(copy, "Empty"))).toBe(true);
    const vault = await site.vaults.open({ userId: andy }, made.id, "edit");
    expect((await vault.list("a")).folders).toEqual(["b"]);
    expect(await vault.listOutside()).toEqual({ waiting: [], held: [] });
    expect((await vault.history("a/b/c/d/e/f/Deep note.md")).entries).toMatchObject([{ action: "created", author: "andy", source: "web" }]);
  });

  it("opens in place by adding only a history, and refuses to open the same notes twice", async () => { // T01
    const files = { ...NOTES, ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`many/${i}.md`, `note ${i}`])) };
    const top = fill("Notes", files);
    const before = state(top);
    const made = await open("Notes", false);
    expect(state(top)).toEqual(before);
    expect(git(top, "status", "--porcelain", "-z")).toBe("?? .obsidian/\0?? pic.png\0");
    expect(git(top, "rev-list", "--count", "HEAD").trim()).toBe("2");
    const vault = await site.vaults.open({ userId: andy }, made.id, "edit");
    const { revision } = await vault.read("Home.md");
    await vault.save({ path: "Home.md", expected: revision, bytes: new TextEncoder().encode("new"), actor: { kind: "web", name: "andy" } });
    expect(readFileSync(join(top, "Home.md"), "utf8")).toBe("new");
    for (const path of ["Notes", "Notes/a"]) for (const copy of [true, false]) await expect(open(path, copy)).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
    await expect(open("", true)).rejects.toMatchObject({ code: "ALREADY_EXISTS" });
  });

  it("keeps the history of a clean repository, and refuses others in place", async () => { // T16
    const top = fill("Repo", { "Old.md": "old" });
    git(top, "init", "-qb", "trunk");
    const problems = async () => (await site.vaults.preview(andy, { root: 0, path: "Repo" })).inPlace;
    expect(await problems()).toEqual([expect.stringContaining("no commits yet")]);
    git(top, "add", "-A"); git(top, "commit", "-qm", "mine");
    expect(await problems()).toEqual([]);
    writeFileSync(join(top, "Old.md"), "changed");
    expect(await problems()).toEqual([expect.stringContaining("not committed")]);
    git(top, "add", "-A");
    expect(await problems()).toEqual([expect.stringContaining("not committed")]);
    git(top, "commit", "-qm", "second");
    git(top, "config", "credential.https://user:secret@example.com.helper", "!touch pwned");
    expect(await problems()).toEqual([expect.stringMatching(/: credential\.helper\.$/)]);
    await expect(open("Repo", false)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(git(top, "rev-list", "--count", "HEAD").trim()).toBe("2");
    git(top, "config", "--remove-section", "credential.https://user:secret@example.com");
    writeFileSync(join(top, "New.md"), "new");
    const made = await open("Repo", false);
    const vault = await site.vaults.open({ userId: andy }, made.id, "read");
    expect((await vault.history("Old.md")).entries.map((e) => e.summary)).toEqual(["second", "mine"]);
    expect((await vault.history("New.md")).entries).toHaveLength(1);
  });

  it("refuses its own folders, links, hidden folders, parts of other repositories and ordinary users", async () => {
    fill("Big/part", { "x.md": "x" });
    git(join(site.outside, "Big"), "init", "-q");
    expect((await site.vaults.preview(andy, { root: 0, path: "Big/part" })).inPlace).toEqual(["It is part of a larger Git repository."]);
    expect((await open("Big/part", true)).access).toBe("edit");
    symlinkSync(site.state, join(site.outside, "sly"));
    fill(".hidden", { "x.md": "x" });
    for (const path of ["sly", ".hidden", "../state", "Big/../..", "/etc"]) await expect(site.vaults.preview(andy, { root: 0, path })).rejects.toMatchObject({ code: "PATH_INVALID" });
    await expect(site.vaults.preview(andy, { root: 1, path: "" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { Vaults } = await import("../../src/server/vault/vaults.ts");
    const wide = new Vaults(site.accounts, site.root, site.state, [dirname(site.root)]);
    for (const path of ["", "state", "vaults"]) await expect(wide.preview(andy, { root: 0, path })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const sam = await site.accounts.createUser("sam", PASSWORD);
    expect(sam.admin).toBe(false);
    for (const attempt of [() => site.vaults.browse(sam.id, { root: 0, path: "" }), () => site.vaults.preview(sam.id, { root: 0, path: "Big" }),
      () => site.vaults.adopt(sam.id, { place: { root: 0, path: "Big" }, name: "x", copy: true })]) await expect(attempt()).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("takes back what it added when opening fails", async () => {
    const top = fill("Notes");
    const before = state(top);
    const { addVault } = site.accounts;
    site.accounts.addVault = () => { throw new Error("disk full"); };
    for (const copy of [true, false]) await expect(open("Notes", copy)).rejects.toThrow("disk full");
    site.accounts.addVault = addVault;
    expect(existsSync(join(top, ".git"))).toBe(false);
    expect(state(top)).toEqual(before);
    expect(readdirSync(site.root)).toEqual([]);
    expect(readdirSync(join(site.state, "vaults"))).toEqual([]);
  });
});

describe("link warnings", () => {
  it("names the notes whose links would break, and only those", async () => {
    const top = fill("Links", {
      "Index.md": "[a](Folder/A.md#part) and [web](https://example.com/Folder/A.md)", "Folder/A.md": "[b](<B note.md>)", "Folder/B note.md": "[up](../Index.md)",
      "Ref.md": "[x][1]\n\n[1]: Folder/B%20note.md", "Dead.md": "[gone](Folder/None.md)", "Plain.md": "Folder/A.md",
    });
    const vault = await Vault.open(top, join(site.state, "x")).catch(() => null);
    expect(vault).toBeNull(); // not a vault yet
    const made = await open("Links", true);
    const links = await site.vaults.open({ userId: andy }, made.id, "read");
    expect((await links.linksBrokenBy("Folder", "Moved")).sort()).toEqual(["Index.md", "Ref.md"]);
    expect((await links.linksBrokenBy("Folder", "Deep/Moved")).sort()).toEqual(["Folder/B note.md", "Index.md", "Ref.md"]);
    expect((await links.linksBrokenBy("Folder/A.md", null)).sort()).toEqual(["Index.md"]);
    expect(await links.linksBrokenBy("Plain.md", "Other.md")).toEqual([]);
  });
});

describe("first-run setup", () => {
  const headers = { host: "notes.example.com", origin: ORIGIN };
  it("creates the first user once, and signs them in", async () => {
    const server = await makeServer();
    const setup = (payload: object, extra = {}) => server.app.inject({ method: "POST", url: "/api/setup", headers: { ...headers, ...extra }, payload });
    const needed = async () => (await server.app.inject({ url: "/api/setup", headers })).json();
    expect(await needed()).toEqual({ needed: true, code: false, provider: null });
    expect((await setup({ username: "andy", password: "short" })).statusCode).toBe(400);
    expect((await setup({ username: "andy", password: PASSWORD }, { origin: "https://evil.example" })).statusCode).toBe(403);
    const both = await Promise.all([setup({ username: "andy", password: PASSWORD }), setup({ username: "eve", password: PASSWORD })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(server.accounts.users()).toMatchObject([{ admin: true }]);
    const cookie = String(both.find((r) => r.statusCode === 201)!.headers["set-cookie"]).split(";")[0]!;
    expect((await server.app.inject({ url: "/api/session", headers: { ...headers, cookie } })).json().user.admin).toBe(true);
    expect(await needed()).toMatchObject({ needed: false });
    expect((await setup({ username: "eve", password: PASSWORD })).statusCode).toBe(409);
    await server.close();
  });
  it("asks for the server's code when others could reach it", async () => {
    const server = await makeServer(undefined, "abcd2345");
    const setup = (code?: string) => server.app.inject({ method: "POST", url: "/api/setup", headers, payload: { username: "andy", password: PASSWORD, code } });
    expect((await setup()).statusCode).toBe(403);
    expect((await setup("wrong")).statusCode).toBe(403);
    expect(server.accounts.users()).toEqual([]);
    expect((await setup(" ABCD2345 ")).statusCode).toBe(201);
    await server.close();
  });
});
