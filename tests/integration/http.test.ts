import { ChangeSet, Text } from "@codemirror/state";
import { rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ORIGIN, PASSWORD, bytes, makeServer } from "../helpers/vault.ts";

type Json = Record<string, any>;
type Server = Awaited<ReturnType<typeof makeServer>>;
const HOST = "notes.example.com";

async function signIn({ app }: Server, username: string) {
  const reply = await app.inject({ method: "POST", url: "/api/session", headers: { host: HOST, origin: ORIGIN }, payload: { username, password: PASSWORD } });
  expect(reply.statusCode).toBe(200);
  const cookie = String(reply.headers["set-cookie"]).split(";")[0]!;
  const call = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: Json) => {
    const result = await app.inject({ method, url: `/api${url}`, headers: { host: HOST, origin: ORIGIN, cookie }, ...(body && { payload: body }) });
    return { status: result.statusCode, body: (result.body ? result.json() : null) as Json };
  };
  return { cookie, call };
}
const q = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

let server: Server;
let andy: Awaited<ReturnType<typeof signIn>>;
let v: string;
let root: string;
beforeAll(async () => {
  server = await makeServer();
  await server.accounts.createUser("andy", PASSWORD);
  await server.accounts.createUser("sam", PASSWORD);
  andy = await signIn(server, "andy");
  const made = await andy.call("POST", "/vaults", { name: "Notes" });
  expect(made).toMatchObject({ status: 201, body: { name: "Notes", access: "edit" } });
  v = `/vaults/${made.body.id}`;
  root = join(server.root, "notes");
});
afterAll(async () => { expect(server.errors).toEqual([]); await server.close(); });

describe("signing in", () => {
  it("uses a protected cookie, and signing out ends the session on the server", async () => {
    const { app } = server;
    const headers = { host: HOST, origin: ORIGIN };
    const wrong = await app.inject({ method: "POST", url: "/api/session", headers, payload: { username: "andy", password: "wrong password here" } });
    const nobody = await app.inject({ method: "POST", url: "/api/session", headers, payload: { username: "nobody", password: PASSWORD } });
    expect([wrong.statusCode, wrong.body, wrong.headers["set-cookie"]]).toEqual([401, nobody.body, undefined]);
    const good = await app.inject({ method: "POST", url: "/api/session", headers, payload: { username: "Andy", password: PASSWORD } });
    expect(good.headers["set-cookie"]).toMatch(/^__Host-branchmark=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
    expect(good.body).not.toContain("argon2");
    const { cookie, call } = await signIn(server, "andy");
    expect((await call("GET", "/session")).body.user.username).toBe("andy");
    expect((await call("DELETE", "/session")).status).toBe(204);
    expect((await app.inject({ url: "/api/session", headers: { host: HOST, cookie } })).statusCode).toBe(401);
  });

  it("ends sessions when the password changes, the user is disabled or time runs out", async () => {
    const { accounts } = server;
    const { id } = await accounts.createUser("pat", PASSWORD);
    const first = await signIn(server, "pat");
    await accounts.setPassword(id, PASSWORD);
    expect((await first.call("GET", "/vaults")).status).toBe(401);
    const second = await signIn(server, "pat");
    accounts.setDisabled(id, true);
    accounts.setDisabled(id, false);
    expect((await second.call("GET", "/vaults")).status).toBe(401);
    const { session } = (await accounts.signIn("pat", PASSWORD))!;
    expect(accounts.sessionUser(session)?.id).toBe(id);
    expect(accounts.sessionUser(session, Date.now() + 31 * 86_400_000)).toBeNull();
  });

  it("limits attempts, and requests from other sites and hosts", async () => { // T10
    const small = await makeServer({ all: 100, signIn: 3 });
    const attempt = () => small.app.inject({ method: "POST", url: "/api/session", headers: { host: HOST, origin: ORIGIN }, payload: { username: "x", password: "y" } });
    expect([(await attempt()).statusCode, (await attempt()).statusCode, (await attempt()).statusCode, (await attempt()).statusCode]).toEqual([401, 401, 401, 429]);
    await small.close();

    const send = async (headers: Json, payload: string | object = { name: "Sneaky" }) =>
      (await server.app.inject({ method: "POST", url: "/api/vaults", headers: { host: HOST, cookie: andy.cookie, ...headers }, payload })).statusCode;
    expect(await send({})).toBe(403);
    expect(await send({ origin: "https://evil.example" })).toBe(403);
    expect(await send({ origin: "null" })).toBe(403);
    expect(await send({ origin: ORIGIN, host: "evil.example" })).toBe(403);
    expect(await send({ origin: ORIGIN, "content-type": "text/plain" }, "{}")).toBe(415);
    expect((await andy.call("GET", "/vaults")).body.vaults).toHaveLength(1);
  });

  it("counts refused requests and pages too, and whole IPv6 networks as one visitor", async () => {
    const small = await makeServer({ all: 5, signIn: 3 });
    const codes = async (count: number, ask: (i: number) => object) => { const all = []; for (let i = 0; i < count; i++) all.push((await small.app.inject({ headers: { host: HOST }, ...ask(i) })).statusCode); return all; };
    expect(await codes(6, () => ({ method: "POST", url: "/mcp", payload: {}, remoteAddress: "192.0.2.1" }))).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await codes(6, () => ({ url: "/api/vaults", remoteAddress: "192.0.2.2" }))).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await codes(6, () => ({ url: "/nowhere", remoteAddress: "192.0.2.3" }))).toEqual([404, 404, 404, 404, 404, 429]);
    expect((await codes(8, () => ({ url: "/healthz", remoteAddress: "192.0.2.3" }))).every((code) => code === 200)).toBe(true);
    expect(await codes(4, (i) => ({ method: "POST", url: "/api/session", remoteAddress: `2001:db8:1:${i}::1`, headers: { host: HOST, origin: ORIGIN }, payload: { username: "x", password: "y" } }))).toEqual([401, 401, 401, 429]);
    await small.close();
  });

  it("keeps strangers from filling the sign-in queue or the memory", async () => {
    const { app, close } = await makeServer();
    const post = (payload: object) => app.inject({ method: "POST", url: "/api/session", headers: { origin: ORIGIN, host: "notes.example.com" }, payload });
    const statuses = (await Promise.all(Array.from({ length: 24 }, () => post({ username: "nobody", password: "x" })))).map((r) => r.statusCode);
    expect(statuses.filter((s) => s === 401)).toHaveLength(20);
    expect(statuses.filter((s) => s === 413)).toHaveLength(4);
    expect((await post({ username: "nobody", password: "x" })).statusCode).toBe(401); // the queue empties again
    expect((await post({ username: "nobody", password: "x".repeat(40_000) })).statusCode).toBe(413);
    await close();
  });

  it("asks for a session on every API route", async () => { // T10
    const { app } = server;
    const routes = app.printRoutes({ commonPrefix: false });
    expect(routes).toContain("events");
    const id = "00000000-0000-4000-8000-000000000000";
    const all = ["GET /session", "DELETE /session", "GET /vaults", "POST /vaults", "GET /tokens", "POST /tokens", `DELETE /tokens/${id}`,
      ...["GET /tree", "GET /notes", "POST /notes", "PATCH /notes", "POST /folders", "GET /folders/inspect", "POST /move", "POST /trash", "GET /trash", "POST /trash/restore",
        "GET /search", "POST /search/rebuild", "GET /history", "GET /history/version", "POST /history/compare", "POST /history/restore",
        "GET /outside", "POST /outside/accept", "POST /outside/undo", "GET /events"].map((r) => r.replace(" ", ` /vaults/${id}`))];
    for (const route of all) {
      const [method, url] = route.split(" ") as ["GET", string];
      const reply = await app.inject({ method, url: `/api${url}`, headers: { host: HOST, origin: ORIGIN }, ...(method !== "GET" && { payload: {} }) });
      expect([route, reply.statusCode]).toEqual([route, 401]);
    }
    const sam = await signIn(server, "sam");
    for (const path of ["/tree", "/notes?path=a.md", "/search?q=a", "/history?path=a.md", "/trash", "/outside", "/events"])
      expect([path, (await sam.call("GET", v + path)).status]).toEqual([path, 404]);
    expect((await sam.call("GET", "/vaults")).body).toEqual({ vaults: [] });
  });

  it("answers health checks at any address, without details", async () => {
    for (const url of ["/healthz", "/readyz"]) {
      const reply = await server.app.inject({ url, headers: { host: "10.0.0.5:8080" } });
      expect([reply.statusCode, reply.body]).toEqual([200, '{"ok":true}']);
    }
    expect((await server.app.inject({ url: "/", headers: { host: HOST } })).statusCode).toBe(404);
  });
});

describe("notes over the API", () => {
  it("saves an editor's changes without touching other bytes", async () => { // T07, T19
    const original = "\uFEFFone\r\ntwo\nthree\r\n";
    const made = await andy.call("POST", `${v}/notes`, { path: "Mixed.md", content: original });
    expect(made.status).toBe(201);
    const read = await andy.call("GET", `${v}/notes${q({ path: "Mixed.md" })}`);
    expect(read.body).toEqual({ path: "Mixed.md", revision: made.body.revision, content: original.slice(1) });
    const doc = Text.of(read.body.content.split(/\r\n|\r|\n/));
    const changes = ChangeSet.of({ from: 4, to: 7, insert: "TWO" }, doc.length).toJSON();
    const save = { path: "Mixed.md", expected: read.body.revision, changes };
    const saved = await andy.call("PATCH", `${v}/notes`, save);
    expect(saved).toMatchObject({ status: 200, body: { changed: true } });
    expect((await andy.call("GET", `${v}/notes${q({ path: "Mixed.md" })}`)).body.content).toBe("one\r\nTWO\nthree\r\n");
    expect(await andy.call("PATCH", `${v}/notes`, save)).toMatchObject({ status: 409, body: { error: { code: "REVISION_CONFLICT", details: { revision: saved.body.revision } } } });
    expect(await andy.call("PATCH", `${v}/notes`, { ...save, expected: saved.body.revision, changes: [3] })).toMatchObject({ status: 422 });
    expect(await andy.call("PATCH", `${v}/notes`, { ...save, changes: [-1] })).toMatchObject({ status: 400 });

    const history = (await andy.call("GET", `${v}/history${q({ path: "Mixed.md" })}`)).body;
    expect(history.entries.map((e: Json) => [e.action, e.author, e.source])).toEqual([["edited", "andy", "web"], ["created", "andy", "web"]]);
    const old = { commit: history.entries[1].commit, path: "Mixed.md" };
    expect((await andy.call("GET", `${v}/history/version${q(old)}`)).body.content).toBe(original.slice(1));
    expect((await andy.call("POST", `${v}/history/compare`, { older: old, newer: { current: "Mixed.md" } })).body.patch).toContain("-two\n+TWO");
    const back = await andy.call("POST", `${v}/history/restore`, { path: "Mixed.md", expected: saved.body.revision, version: old });
    expect(back.body.revision).toBe(made.body.revision);
  });

  it("creates, moves, trashes and restores folders", async () => {
    expect((await andy.call("POST", `${v}/folders`, { path: "Projects/Empty" })).status).toBe(201);
    await andy.call("POST", `${v}/notes`, { path: "Projects/Plan.md", content: "# Plan\n" });
    expect((await andy.call("GET", `${v}/tree${q({ path: "Projects" })}`)).body).toEqual({ folders: ["Empty"], notes: ["Plan.md"], files: [] });
    const look = async (path: string) => (await andy.call("GET", `${v}/folders/inspect${q({ path })}`)).body;
    const moved = await andy.call("POST", `${v}/move`, { path: "Projects", kind: "folder", expected: (await look("Projects")).revision, to: "Archive/Projects" });
    expect(moved).toMatchObject({ status: 200, body: { path: "Archive/Projects" } });
    expect((await andy.call("GET", `${v}/search?q=plan`)).body.results).toMatchObject([{ path: "Archive/Projects/Plan.md" }]);
    const trashed = await andy.call("POST", `${v}/trash`, { path: "Archive", kind: "folder", expected: (await look("Archive")).revision });
    expect((await andy.call("GET", `${v}/search?q=plan`)).body.results).toEqual([]);
    expect((await andy.call("GET", `${v}/trash`)).body.items).toMatchObject([{ id: trashed.body.id, path: "Archive", deletedBy: "andy" }]);
    expect((await andy.call("POST", `${v}/trash/restore`, { id: trashed.body.id })).status).toBe(200);
    expect((await andy.call("GET", `${v}/tree${q({ path: "Archive/Projects" })}`)).body).toEqual({ folders: ["Empty"], notes: ["Plan.md"], files: [] });
  });

  it("refuses bad paths and input without revealing server paths", async () => {
    for (const path of ["../a.md", "/etc/a.md", ".git/a.md", "a\\b.md", "a\0.md", "a.txt", ""]) {
      const reply = await andy.call("GET", `${v}/notes${q({ path })}`);
      expect([path, reply.status, reply.body.error.code]).toEqual([path, 400, "PATH_INVALID"]);
      expect(JSON.stringify(reply.body)).not.toContain(server.root);
    }
    expect(await andy.call("GET", `${v}/notes`)).toMatchObject({ status: 400, body: { error: { code: "INVALID_INPUT" } } });
    expect(await andy.call("GET", "/vaults/nope/tree")).toMatchObject({ status: 400 });
    expect(await andy.call("POST", `${v}/notes`, { path: "Big.md", content: "x".repeat(2 * 1024 * 1024 + 1) })).toMatchObject({ status: 413 });
    expect(await andy.call("POST", `${v}/notes`, { path: "Big.md", content: "x".repeat(9 * 1024 * 1024) })).toMatchObject({ status: 413 });
    writeFileSync(join(root, "Latin.md"), Uint8Array.of(0x63, 0x61, 0x66, 0xe9));
    expect(await andy.call("GET", `${v}/notes${q({ path: "Latin.md" })}`)).toMatchObject({ status: 422, body: { error: { code: "UNSUPPORTED_ENCODING" } } });
    rmSync(join(root, "Latin.md"));
  });

  it("manages tokens, and shows each secret once", async () => {
    const made = await andy.call("POST", "/tokens", { vaultId: v.split("/")[2], name: "Claude" });
    expect(made).toMatchObject({ status: 201, body: { token: expect.stringMatching(/^bmk_/), info: { name: "Claude", access: "read" } } });
    const listed = await andy.call("GET", "/tokens");
    expect(listed.body.tokens).toEqual([made.body.info]);
    const sam = await signIn(server, "sam");
    expect((await sam.call("DELETE", `/tokens/${made.body.info.id}`)).status).toBe(404);
    expect((await sam.call("POST", "/tokens", { vaultId: v.split("/")[2], name: "Mine" })).status).toBe(404);
    expect((await andy.call("DELETE", `/tokens/${made.body.info.id}`)).status).toBe(204);
    expect((await andy.call("GET", "/tokens")).body.tokens).toEqual([]);
    // An API token is for MCP only.
    expect((await server.app.inject({ url: "/api/vaults", headers: { host: HOST, authorization: `Bearer ${made.body.token}` } })).statusCode).toBe(401);
  });
});

describe("live changes and other programs", () => {
  /** Reads the event stream over a real connection. */
  async function listen(cookie: string) {
    if (!server.app.server.listening) await server.app.listen({ host: "127.0.0.1", port: 0 });
    const events: Json[] = [];
    let ended = false;
    const { port } = server.app.server.address() as AddressInfo;
    await new Promise<void>((resolve, reject) => {
      httpRequest({ host: "127.0.0.1", port, path: `/api${v}/events`, headers: { host: HOST, cookie } }, (reply) => {
        expect([reply.statusCode, reply.headers["content-type"], reply.headers["cache-control"]]).toEqual([200, "text/event-stream", "no-store"]);
        let text = "";
        reply.setEncoding("utf8").on("data", (chunk: string) => {
          text += chunk;
          for (let end; (end = text.indexOf("\n\n")) >= 0; text = text.slice(end + 2)) {
            const data = /^data: (.*)$/m.exec(text.slice(0, end))?.[1];
            if (data) events.push(JSON.parse(data)); else resolve();
          }
        }).on("end", () => { ended = true; }).on("error", () => { ended = true; });
      }).on("error", reject).end();
    });
    return { events, ended: () => ended };
  }

  it("announces changes from the browser, an AI and other programs, then records the last", async () => { // T07, T08
    const { events } = await listen(andy.cookie);
    const { body: { revision } } = await andy.call("POST", `${v}/notes`, { path: "Live.md", content: "secret words\n" });
    await expect.poll(() => events).toContainEqual({ operation: "save", from: null, to: "Live.md", paths: [], revision, actor: { kind: "web", name: "andy" } });

    const id = v.split("/")[2]!;
    const { accounts, vaults } = server;
    const userId = accounts.users().find((u) => u.username === "andy")!.id;
    const vault = await vaults.open({ userId }, id, "edit");
    const stop = vault.subscribe(() => { throw new Error("A broken listener must not break saving."); });
    await vault.save({ path: "Live.md", expected: revision, bytes: bytes("changed\n"), actor: { kind: "mcp", name: "Claude" } });
    await expect.poll(() => events.at(-1)).toMatchObject({ operation: "save", from: "Live.md", actor: { kind: "mcp", name: "Claude" } });

    stop();

    writeFileSync(join(root, "Live.md"), "zebra from Obsidian\n");
    writeFileSync(join(root, "Fresh.md"), "giraffe\n");
    const start = Date.now();
    expect(await vault.recordOutside(start)).toMatchObject({ commit: null });
    await expect.poll(() => events.at(-1)).toMatchObject({ operation: "outside", paths: expect.arrayContaining(["Live.md", "Fresh.md"]) });
    expect((await andy.call("GET", `${v}/search?q=zebra`)).body.results).toMatchObject([{ path: "Live.md" }]);
    expect((await andy.call("GET", `${v}/search?q=giraffe`)).body.results).toMatchObject([{ path: "Fresh.md" }]);
    expect((await andy.call("GET", `${v}/search?q=changed`)).body.results).toEqual([]);
    expect(await andy.call("PATCH", `${v}/notes`, { path: "Live.md", expected: revision, changes: [13] })).toMatchObject({ status: 409 });
    expect(await vault.recordOutside(start + 60_000)).toMatchObject({ recorded: [{ path: "Live.md" }, { path: "Fresh.md" }] });
    await expect.poll(() => events.some((e) => e.operation === "record" && e.actor.kind === "outside")).toBe(true);

    rmSync(join(root, "Fresh.md"));
    const { body } = await andy.call("GET", `${v}/outside`);
    expect(body.held).toMatchObject([{ change: "deleted", path: "Fresh.md", reason: "deleted" }]);
    expect((await andy.call("GET", `${v}/search?q=giraffe`)).body.results).toEqual([]);
    expect((await andy.call("POST", `${v}/outside/undo`, { path: "Fresh.md" })).status).toBe(204);
    expect((await andy.call("GET", `${v}/search?q=giraffe`)).body.results).toHaveLength(1);
    rmSync(join(root, "Fresh.md"));
    const [{ reason, ...change }] = (await andy.call("GET", `${v}/outside`)).body.held;
    expect((await andy.call("POST", `${v}/outside/accept`, { changes: [change] })).body.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(JSON.stringify(events)).not.toMatch(/secret|zebra|giraffe/);
  });

  it("ends the stream once the session ends", async () => {
    const second = await signIn(server, "andy");
    const stream = await listen(second.cookie);
    await second.call("DELETE", "/session");
    await andy.call("POST", `${v}/notes`, { path: "After.md", content: "x" });
    await expect.poll(stream.ended).toBe(true);
    expect(stream.events).toEqual([]);
  });
});
