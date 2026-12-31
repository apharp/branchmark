import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FILE_TYPES, MAX_FILE_BYTES, checkFile } from "../../src/server/vault/files.ts";
import { STEPS, Vault } from "../../src/server/vault/vault.ts";
import { ORIGIN, PASSWORD, bytes, makeServer, makeVault } from "../helpers/vault.ts";

const actor = { kind: "web", name: "Owner" } as const;
const code = (value: string) => ({ code: value });
const png = (rest = "") => new Uint8Array(Buffer.from(`\x89PNG\r\n\x1a\n${rest}`, "latin1"));

describe("names and contents", () => {
  it("makes names safe on every disk, and keeps ordinary ones as they are", () => {
    for (const [given, kept] of [["Map of été 🙂.PNG", "Map of été 🙂.PNG"], ["../../etc/x.png", "x.png"], ["C:\\fake\\y.png", "y.png"], [".hidden.png", "hidden.png"],
      ["a:b*c?.png", "a b c.png"], ["  .png .png", "png.png"], ["evil\u202Egnp.png", "evil gnp.png"], ["e\u0301.png", "é.png"]] as const) expect(checkFile(given, png())).toBe(kept);
    const long = checkFile(`${"é".repeat(300)}.png`, png());
    expect(Buffer.byteLength(long)).toBeLessThan(200);
    expect(long).toMatch(/^é+\.png$/);
  });
  it("refuses other types, empty and oversized files, and pictures that are something else", () => {
    for (const name of ["page.html", "run.exe", "script.js", "Note.md", "png", ".png", "x.png/", "x.constructor"]) expect(() => checkFile(name, png()), name).toThrow(expect.objectContaining(code("INVALID_INPUT")));
    expect(() => checkFile("a.png", new Uint8Array())).toThrow(/empty/);
    expect(() => checkFile("a.png", bytes("<html><script>"))).toThrow(/content does not/);
    expect(() => checkFile("a.svg", bytes("<html>"))).toThrow(/content does not/);
    expect(checkFile("a.svg", bytes("<?xml version='1.0'?>\n<svg xmlns='x'/>"))).toBe("a.svg");
    expect(() => checkFile("a.txt", new Uint8Array(MAX_FILE_BYTES + 1))).toThrow(expect.objectContaining(code("LIMIT_EXCEEDED")));
  });
});

describe("in a vault", () => {
  it("adds a file as one commit, keeps the same file once, and numbers another of the same name", async () => {
    const v = makeVault();
    const vault = await Vault.open(v.root, v.state);
    const first = await vault.addFile({ name: "map.png", bytes: png("one"), actor });
    expect(first.path).toBe("_attachments/map.png");
    expect(v.commits()).toBe(2);
    expect(v.git("show", "--name-only", "--format=", "HEAD").trim()).toBe("_attachments/map.png");
    expect(await vault.addFile({ name: "map.png", bytes: png("one"), actor })).toEqual({ ...first, commit: null });
    expect((await vault.addFile({ name: "map.png", bytes: png("two"), actor })).path).toBe("_attachments/map 2.png");
    expect((await vault.addFile({ name: "Map.png", bytes: png("three"), actor })).path).not.toMatch(/map\.png$/i);
    expect(v.commits()).toBe(4);
    expect(new Uint8Array(readFileSync(join(v.root, first.path)))).toEqual(png("one"));
    expect((await vault.list("_attachments")).files).toHaveLength(3);
    expect((await vault.list("_attachments")).notes).toEqual([]);
    expect(v.git("status", "--porcelain")).toBe("");
  });

  it("adds many at once without losing any", async () => {
    const v = makeVault();
    const vault = await Vault.open(v.root, v.state);
    const added = await Promise.all(Array.from({ length: 8 }, (_, i) => vault.addFile({ name: "image.png", bytes: png(String(i)), actor })));
    expect(new Set(added.map((a) => a.path)).size).toBe(8);
    for (const [i, { path }] of added.entries()) expect(new Uint8Array(readFileSync(join(v.root, path)))).toEqual(png(String(i)));
  });

  it("uses an attachments folder that has other capitals", async () => {
    const v = makeVault({ "_Attachments/old.png": "x" });
    const vault = await Vault.open(v.root, v.state);
    const { path } = await vault.addFile({ name: "new.png", bytes: png(), actor });
    expect(readdirSync(v.root).filter((f) => /attach/i.test(f))).toHaveLength(1 + Number(path.startsWith("_attachments/") && !existsSync(join(v.root, "_ATTACHMENTS"))));
    expect(existsSync(join(v.root, path))).toBe(true);
  });

  it("never leaves the vault, whatever is in the way", async () => {
    const v = makeVault();
    const away = join(v.base, "away");
    mkdirSync(away);
    writeFileSync(join(away, "secret.png"), "secret");
    symlinkSync(away, join(v.root, "_attachments"));
    symlinkSync(join(away, "secret.png"), join(v.root, "link.png"));
    const vault = await Vault.open(v.root, v.state);
    await expect(vault.addFile({ name: "a.png", bytes: png(), actor })).rejects.toHaveProperty("code");
    expect(readdirSync(away)).toEqual(["secret.png"]);
    for (const path of ["link.png", "_attachments/secret.png", "../away/secret.png", ".git/x.png", "/etc/x.png"]) await expect(vault.attachment(path), path).rejects.toHaveProperty("code");
  });

  it("moves, trashes and restores a file with its exact bytes", async () => {
    const v = makeVault();
    const vault = await Vault.open(v.root, v.state);
    const { path } = await vault.addFile({ name: "map.png", bytes: png("\0\r\n\xff"), actor });
    const expected = await vault.fileRevision(path);
    await expect(vault.move({ path, to: "Projects/map.md", kind: "file", expected, actor })).rejects.toHaveProperty("code");
    await expect(vault.move({ path, to: "Projects/map.png", kind: "file", expected: "sha256:0", actor })).rejects.toMatchObject(code("REVISION_CONFLICT"));
    await vault.move({ path, to: "Projects/map.png", kind: "file", expected, actor });
    expect(existsSync(join(v.root, path))).toBe(false);
    await vault.trash({ path: "Projects/map.png", kind: "file", expected, actor });
    expect(existsSync(join(v.root, "Projects/map.png"))).toBe(false);
    const [item] = await vault.listTrash();
    await vault.restoreTrash({ id: item!.id, actor });
    expect(new Uint8Array(readFileSync(join(v.root, "Projects/map.png")))).toEqual(png("\0\r\n\xff"));
    expect(v.git("status", "--porcelain")).toBe("");
  });

  for (const step of STEPS)
    it(`adding, killed after ${step}, leaves either the whole file or nothing`, async () => {
      const v = makeVault();
      const child = spawn(process.execPath, ["tests/helpers/crash-file.ts", v.root, v.state, step], { stdio: "inherit" });
      expect((await once(child, "exit"))[1]).toBe("SIGKILL");
      const vault = await Vault.open(v.root, v.state);
      const there = existsSync(join(v.root, "_attachments/map.png"));
      expect(v.commits()).toBe(there ? 2 : 1);
      if (there) expect(v.disk("_attachments/map.png")).toContain("crash");
      expect(readdirSync(join(v.state, "pending"))).toEqual([]);
      expect(v.git("status", "--porcelain")).toBe("");
      expect((await vault.addFile({ name: "map.png", bytes: png("crash"), actor })).path).toBe("_attachments/map.png");
    });
});

describe("over HTTP", () => {
  let server: Awaited<ReturnType<typeof makeServer>>;
  let v: string;
  let root: string;
  const cookies: Record<string, string> = {};
  const host = "notes.example.com";
  beforeAll(async () => {
    server = await makeServer();
    for (const name of ["andy", "sam", "pat"]) {
      await server.accounts.createUser(name, PASSWORD);
      const reply = await server.app.inject({ method: "POST", url: "/api/session", headers: { host, origin: ORIGIN }, payload: { username: name, password: PASSWORD } });
      cookies[name] = String(reply.headers["set-cookie"]).split(";")[0]!;
    }
    const made = await server.app.inject({ method: "POST", url: "/api/vaults", headers: { host, origin: ORIGIN, cookie: cookies.andy! }, payload: { name: "Files" } });
    v = `/api/vaults/${made.json().id}`;
    root = join(server.root, "files");
    const sam = server.accounts.users().find((u) => u.username === "sam")!;
    const db = new DatabaseSync(join(server.state, "app.sqlite")); // sharing has no public method yet
    db.prepare("INSERT INTO members (vault_id, user_id, access) VALUES (?, ?, 'read')").run(made.json().id, sam.id);
    db.close();
  });
  afterAll(async () => { expect(server.errors).toEqual([]); await server.close(); });
  const add = (name: string, body: Uint8Array | string, { as = "andy", origin = ORIGIN, type = "application/octet-stream" } = {}) =>
    server.app.inject({ method: "POST", url: `${v}/attachments?${new URLSearchParams({ name })}`, headers: { host, origin, cookie: cookies[as]!, "content-type": type }, payload: Buffer.from(body) });
  const get = (path: string, as = "andy", headers = {}) => server.app.inject({ url: `${v}/attachments?${new URLSearchParams({ path })}`, headers: { host, cookie: cookies[as] ?? "", ...headers } });

  it("shows pictures, downloads the rest, and lets nothing in a file run", async () => {
    const svg = "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
    expect((await add("ma'p é.svg", svg)).json().path).toBe("_attachments/ma'p é.svg");
    const shown = await get("_attachments/ma'p é.svg");
    expect(shown.body).toBe(svg);
    expect(shown.headers).toMatchObject({ "content-type": "image/svg+xml", "x-content-type-options": "nosniff", "content-disposition": "inline; filename*=UTF-8''ma%27p%20%C3%A9.svg", "cache-control": "private, no-cache" });
    expect(shown.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'");
    await add("plan.pdf", "%PDF-1.7 x");
    expect((await get("_attachments/plan.pdf")).headers["content-disposition"]).toMatch(/^attachment/);
    const etag = String(shown.headers.etag);
    expect((await get("_attachments/ma'p é.svg", "andy", { "if-none-match": etag })).statusCode).toBe(304);
    utimesSync(join(root, "_attachments/ma'p é.svg"), 1, 1);
    expect((await get("_attachments/ma'p é.svg", "andy", { "if-none-match": etag })).statusCode).toBe(200);
  });

  it("follows the same access rules as notes", async () => {
    await add("rules.png", png());
    expect((await get("_attachments/rules.png", "sam")).statusCode).toBe(200);
    expect((await add("no.png", png(), { as: "sam" })).statusCode).toBe(403);
    expect((await get("_attachments/rules.png", "pat")).statusCode).toBe(404);
    expect((await add("no.png", png(), { as: "pat" })).statusCode).toBe(404);
    expect((await get("_attachments/rules.png", "nobody")).statusCode).toBe(401);
    expect((await add("no.png", png(), { origin: "https://evil.example" })).statusCode).toBe(403);
    expect(existsSync(join(root, "_attachments/no.png"))).toBe(false);
  });

  it("answers bad requests with a plain reason and no paths", async () => {
    writeFileSync(join(root, "page.html"), "<script>");
    const replies = await Promise.all([get("page.html"), get("../../etc/passwd"), get("_attachments/none.png"), get("_attachments"), add("x.html", "x"), add("x.png", "x"), add("x.png", ""),
      add("x.png", png(), { type: "text/plain" }), add("x.txt", new Uint8Array(MAX_FILE_BYTES + 1))]);
    for (const [i, reply] of replies.entries()) {
      expect(reply.statusCode, `${i}: ${reply.body}`).toBeGreaterThanOrEqual(400);
      expect(reply.statusCode, `${i}: ${reply.body}`).toBeLessThan(500);
      expect(reply.body).not.toContain(root);
    }
    expect(replies.at(-1)!.statusCode).toBe(413);
  });
});

it("lists the same file types in the browser as on the server", async () => {
  const { OTHER_FILES, PICTURES } = await import("../../src/web/files.ts");
  expect([...PICTURES, ...OTHER_FILES].sort()).toEqual(Object.keys(FILE_TYPES).sort());
  expect(PICTURES.every((e) => FILE_TYPES[e]!.startsWith("image/"))).toBe(true);
});
