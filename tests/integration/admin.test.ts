import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backUp } from "../../src/server/backup.ts";
import { PASSWORD, makeServer, signIn } from "../helpers/vault.ts";

type Server = Awaited<ReturnType<typeof makeServer>>;
type Person = Awaited<ReturnType<typeof signIn>>;
const OTHER = "another long password";
let server: Server;
let andy: Person;
let sam: Person;
let samId: string;
beforeAll(async () => {
  server = await makeServer();
  await server.accounts.createUser("andy", PASSWORD);
  samId = (await server.accounts.createUser("sam", PASSWORD)).id;
  andy = await signIn(server, "andy");
  sam = await signIn(server, "sam");
});
afterAll(async () => { expect(server.errors).toEqual([]); await server.close(); });
const code = (reply: { status: number; body: Record<string, any> }) => [reply.status, reply.body?.error?.code];
const newVault = async (who: Person, name: string) => (await who.call("POST", "/vaults", { name })).body.id as string;

describe("users", () => {
  it("are managed only by administrators", async () => {
    for (const [method, url, body] of [["GET", "/users"], ["POST", "/users", { username: "eve", password: PASSWORD }], ["PATCH", `/users/${samId}`, { admin: true }], ["POST", `/users/${samId}/password`, { password: OTHER }], ["GET", "/status"]] as const)
      expect(code(await sam.call(method, url, body)), url).toEqual([403, "PERMISSION_DENIED"]);
    const made = await andy.call("POST", "/users", { username: "Pat", password: PASSWORD });
    expect(made).toMatchObject({ status: 201, body: { username: "pat", admin: false, disabled: false } });
    const pat = await signIn(server, "pat");
    expect((await pat.call("GET", "/vaults")).body.vaults).toEqual([]);
    expect((await andy.call("PATCH", `/users/${made.body.id}`, { disabled: true })).body.disabled).toBe(true);
    expect((await pat.call("GET", "/vaults")).status).toBe(401);
    await expect(signIn(server, "pat")).rejects.toThrow();
    await andy.call("PATCH", `/users/${made.body.id}`, { disabled: false });
    await andy.call("POST", `/users/${made.body.id}/password`, { password: OTHER });
    await expect(signIn(server, "pat")).rejects.toThrow();
    await signIn(server, "pat", OTHER);
    expect(JSON.stringify((await andy.call("GET", "/users")).body)).not.toMatch(/argon2|password/);
  });

  it("always include an active administrator", async () => {
    const andyId = (await andy.call("GET", "/session")).body.user.id;
    expect(code(await andy.call("PATCH", `/users/${andyId}`, { admin: false }))).toEqual([400, "INVALID_INPUT"]);
    expect(() => server.accounts.setAdmin(andyId, false)).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
    expect(() => server.accounts.setDisabled(andyId, true)).toThrow(expect.objectContaining({ code: "PRECONDITION_FAILED" }));
    expect(server.accounts.user(andyId)).toMatchObject({ admin: true, disabled: false });
    expect((await andy.call("GET", "/session")).status).toBe(200);
  });

  it("change their own password with the present one, and stay signed in only there", async () => {
    await server.accounts.createUser("kim", PASSWORD);
    const [here, there] = [await signIn(server, "kim"), await signIn(server, "kim")];
    expect(code(await here.call("POST", "/account/password", { current: OTHER, password: OTHER }))).toEqual([403, "PERMISSION_DENIED"]);
    expect(code(await here.call("POST", "/account/password", { current: PASSWORD, password: "short" }))).toEqual([400, "INVALID_INPUT"]);
    expect((await here.call("POST", "/account/password", { current: PASSWORD, password: OTHER })).status).toBe(204);
    expect((await here.call("GET", "/session")).status).toBe(200);
    expect((await there.call("GET", "/session")).status).toBe(401);
    await signIn(server, "kim", OTHER);
  });

  it("choose how notes save", async () => {
    expect((await sam.call("GET", "/session")).body.user.saving).toBe("auto");
    expect((await sam.call("PATCH", "/account", { saving: "manual" })).body.user.saving).toBe("manual");
    expect((await (await signIn(server, "sam")).call("GET", "/session")).body.user.saving).toBe("manual");
    expect((await andy.call("GET", "/session")).body.user.saving).toBe("auto");
    expect((await sam.call("PATCH", "/account", { admin: true })).status).toBe(400);
  });
});

describe("API tokens", () => {
  it("stop when they expire, and show when they were last used", async () => {
    const vaultId = await newVault(andy, "Tokens");
    const made = (await andy.call("POST", "/tokens", { vaultId, name: "Short", days: 30 })).body;
    const forever = (await andy.call("POST", "/tokens", { vaultId, name: "Long" })).body;
    expect(Date.parse(made.info.expires) - Date.now()).toBeGreaterThan(29.9 * 86_400_000);
    expect(forever.info.expires).toBeNull();
    const { accounts } = server;
    const later = Date.now() + 31 * 86_400_000;
    const listed = (id: string) => accounts.tokensFor(accounts.users().find((u) => u.username === "andy")!.id).find((t) => t.id === id)!;
    expect(listed(made.info.id).lastUsed).toBeNull();
    const grant = accounts.findGrant(`Bearer ${made.token}`)!;
    expect(Math.abs(Date.parse(listed(made.info.id).lastUsed!) - Date.now())).toBeLessThan(5_000);
    expect(accounts.findGrant(`Bearer ${made.token}`, later)).toBeNull();
    expect(accounts.currentGrant(grant.tokenId, later)).toBeNull();
    expect(accounts.findGrant(`Bearer ${forever.token}`, later)).not.toBeNull();
    expect((await andy.call("POST", "/tokens", { vaultId, name: "x", days: 0 })).status).toBe(400);
  });
});

describe("sharing", () => {
  it("lets only the owner decide who opens a vault, and what they may do", async () => {
    const id = await newVault(andy, "Shared");
    const at = `/vaults/${id}`;
    await andy.call("POST", `${at}/notes`, { path: "a.md", content: "hello\n" });
    expect(code(await sam.call("GET", `${at}/tree`))).toEqual([404, "NOT_FOUND"]);
    expect(code(await sam.call("POST", `${at}/members`, { username: "sam", access: "edit" }))).toEqual([404, "NOT_FOUND"]);

    expect((await andy.call("POST", `${at}/members`, { username: "Sam", access: "read" })).body.members).toMatchObject([{ username: "andy", owner: true }, { username: "sam", access: "read", owner: false }]);
    expect((await sam.call("GET", "/vaults")).body.vaults).toEqual([{ id, name: "Shared", access: "read", owner: false, ownerName: "andy", outside: true }]);
    expect((await sam.call("GET", `${at}/notes?path=a.md`)).body.content).toBe("hello\n");
    expect(code(await sam.call("POST", `${at}/notes`, { path: "b.md" }))).toEqual([403, "PERMISSION_DENIED"]);
    await andy.call("POST", `${at}/members`, { username: "sam", access: "edit" });
    expect((await sam.call("POST", `${at}/notes`, { path: "b.md" })).status).toBe(201);

    // Editing is not owning.
    for (const [method, url, body] of [["PATCH", at, { name: "Mine" }], ["PATCH", at, { outside: false }], ["DELETE", at], ["GET", `${at}/members`], ["POST", `${at}/members`, { username: "kim", access: "read" }], ["GET", `${at}/remote`], ["POST", `${at}/remote/key`],
      ["POST", `${at}/remote`, { url: "git@example.com:a/b.git" }], ["DELETE", `${at}/remote`]] as const) expect(code(await sam.call(method, url, body)), `${method} ${url}`).toEqual([403, "PERMISSION_DENIED"]);
    const andyId = (await andy.call("GET", "/session")).body.user.id;
    expect((await sam.call("DELETE", `${at}/members/${andyId}`)).status).toBe(403);
    expect((await andy.call("DELETE", `${at}/members/${andyId}`)).status).toBe(400);
    expect((await andy.call("POST", `${at}/members`, { username: "andy", access: "read" })).status).toBe(400);
    expect((await andy.call("POST", `${at}/members`, { username: "nobody", access: "read" })).status).toBe(404);

    // Ending access ends tokens too, even if the vault is shared again.
    const { token } = (await sam.call("POST", "/tokens", { vaultId: id, name: "Claude", access: "edit" })).body;
    expect(server.accounts.findGrant(`Bearer ${token}`)?.access).toBe("edit");
    expect((await andy.call("DELETE", `${at}/members/${samId}`)).status).toBe(204);
    expect((await sam.call("GET", `${at}/tree`)).status).toBe(404);
    await andy.call("POST", `${at}/members`, { username: "sam", access: "edit" });
    expect(server.accounts.findGrant(`Bearer ${token}`)).toBeNull();
    expect((await sam.call("DELETE", `${at}/members/${samId}`)).status).toBe(204); // leaving
    expect((await sam.call("GET", "/vaults")).body.vaults).toEqual([]);
  });

  it("does not show an administrator other people's vaults", async () => {
    const id = await newVault(sam, "Diary");
    expect((await andy.call("GET", `/vaults/${id}/tree`)).status).toBe(404);
    const status = await andy.call("GET", "/status");
    expect(JSON.stringify(status.body)).not.toContain("Diary");
    expect(status.body.vaults).toContainEqual({ id, name: null, ownerName: "sam", problem: null, held: 0, remote: null });
    expect(status.body).toMatchObject({ version: expect.stringMatching(/^\d+\.\d+\.\d+$/), backup: null });
    expect(status.body.disk.vaults.free).toBeGreaterThan(0);
  });
});

describe("managing vaults", () => {
  it("renames, removes and puts back a vault without touching its files", async () => {
    const id = await newVault(andy, "Old name");
    const at = `/vaults/${id}`;
    const folder = join(server.root, "old-name");
    await andy.call("POST", `${at}/notes`, { path: "a.md", content: "keep\n" });
    const { token } = (await andy.call("POST", "/tokens", { vaultId: id, name: "Claude" })).body;
    expect((await andy.call("PATCH", at, { name: " New name " })).body).toEqual({ name: "New name" });
    expect((await andy.call("PATCH", at, { name: "" })).status).toBe(400);
    expect((await andy.call("PATCH", at, { outside: false })).body).toEqual({ outside: false });
    expect((await andy.call("GET", "/vaults")).body.vaults.find((v: { id: string }) => v.id === id)).toMatchObject({ name: "New name", outside: false });
    expect((await andy.call("PATCH", at, { outside: true })).status).toBe(200);
    expect(existsSync(folder)).toBe(true);

    expect((await andy.call("DELETE", at)).status).toBe(204);
    expect((await andy.call("GET", `${at}/tree`)).status).toBe(404);
    expect((await andy.call("GET", "/vaults")).body.vaults.map((v: { id: string }) => v.id)).not.toContain(id);
    expect(server.accounts.findGrant(`Bearer ${token}`)).toBeNull();
    expect(existsSync(join(folder, "a.md"))).toBe(true);
    expect((await andy.call("GET", "/vaults/removed")).body.vaults).toMatchObject([{ id, name: "New name", folder: "old-name" }]);
    expect((await sam.call("GET", "/vaults/removed")).body.vaults).toEqual([]);
    expect((await sam.call("POST", `/vaults/removed/${id}`)).status).toBe(404);

    renameSync(folder, `${folder}-away`);
    expect(code(await andy.call("POST", `/vaults/removed/${id}`))).toEqual([404, "NOT_FOUND"]);
    // A backup does not fail over a removed vault that someone then deleted.
    const to = join(server.outside, "backups");
    mkdirSync(to);
    expect(await backUp({ vaults: server.root, state: server.state, to })).toMatchObject({ complete: true, problems: [] });
    expect((await andy.call("GET", "/status")).body.backup).toMatchObject({ complete: true });
    renameSync(`${folder}-away`, folder);

    expect((await andy.call("POST", `/vaults/removed/${id}`)).body).toMatchObject({ id, name: "New name", owner: true });
    expect((await andy.call("GET", `${at}/notes?path=a.md`)).body.content).toBe("keep\n");
    expect(server.accounts.findGrant(`Bearer ${token}`)).not.toBeNull();
    expect((await andy.call("POST", `${at}/notes`, { path: "b.md" })).status).toBe(201);
  });
});
