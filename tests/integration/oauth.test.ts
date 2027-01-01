import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clientUrl, parseClient, type ReadClient } from "../../src/server/auth/clients.ts";
import { ORIGIN, PASSWORD, bytes, makeServer, signIn } from "../helpers/vault.ts";

const ID = "https://claude.example/oauth/client";
const BACK = "https://claude.example/callback";
const readClient: ReadClient = async (id) => parseClient(clientUrl(id), JSON.stringify({ client_id: id, client_name: "Claude", redirect_uris: [BACK, "http://localhost/callback"], token_endpoint_auth_method: "none" }));
const server = await makeServer(undefined, null, { readClient });
const { accounts, vaults, app } = server;
let andy: Awaited<ReturnType<typeof signIn>>;
let vaultId: string;
let userId: string;
beforeAll(async () => {
  userId = (await accounts.createUser("andy", PASSWORD)).id;
  await accounts.createUser("sam", PASSWORD);
  andy = await signIn(server, "andy");
  vaultId = (await vaults.create(userId, "Notes")).id;
  await (await vaults.open({ userId }, vaultId, "edit")).save({ path: "A.md", expected: null, bytes: bytes("hello\n"), actor: { kind: "web", name: "andy" } });
});
afterAll(async () => { expect(server.errors).toEqual([]); await server.close(); });

const pkce = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, code_challenge: createHash("sha256").update(verifier).digest("base64url") }; };
const requestFor = (code_challenge: string, more: object = {}) => ({ response_type: "code", client_id: ID, redirect_uri: BACK, state: "s 1&", code_challenge, code_challenge_method: "S256", resource: `${ORIGIN}/mcp`, ...more });
const choice = { access: "read", files: false, days: 90 };
const form = async (fields: Record<string, string> | string, headers: object = {}) => {
  const reply = await app.inject({ method: "POST", url: "/oauth/token", headers: { host: "notes.example.com", "content-type": "application/x-www-form-urlencoded", ...headers }, payload: new URLSearchParams(fields).toString() });
  return { status: reply.statusCode, body: reply.json() as Record<string, any>, headers: reply.headers };
};
/** Approves as a person, and returns the code. */
async function approve(more: object = {}, request: object = {}, who = andy) {
  const { verifier, code_challenge } = pkce();
  const reply = await who.call("POST", "/oauth/approve", { request: requestFor(code_challenge, request), vaultId, ...choice, ...more });
  const url = reply.status === 200 ? new URL(reply.body.url) : null;
  return { reply, url, verifier, code: url?.searchParams.get("code") ?? "" };
}
const swap = (code: string, verifier: string, more: Record<string, string> = {}) => form({ grant_type: "authorization_code", client_id: ID, code, code_verifier: verifier, redirect_uri: BACK, resource: `${ORIGIN}/mcp`, ...more });
const renew = (refresh_token: string, more: Record<string, string> = {}) => form({ grant_type: "refresh_token", client_id: ID, refresh_token, ...more });
const connect = async (more: object = {}) => { const { code, verifier } = await approve(more); return (await swap(code, verifier)).body; };
const grant = (token: string) => accounts.findGrant(`Bearer ${token}`);
const invalid = { status: 400, body: { error: "invalid_grant" } };

describe("discovery", () => {
  it("tells apps where to sign in, and answers nothing else at those addresses", async () => {
    const get = (url: string, headers: object = {}) => app.inject({ method: "GET", url, headers: { host: "notes.example.com", ...headers } });
    const refused = await app.inject({ method: "POST", url: "/mcp", headers: { host: "notes.example.com" }, payload: {} });
    expect(refused.statusCode).toBe(401);
    expect(refused.headers["www-authenticate"]).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="vault"`);
    expect((await app.inject({ method: "POST", url: "/mcp", headers: { host: "notes.example.com", authorization: "Bearer bmo_old" }, payload: {} })).headers["www-authenticate"]).toContain('error="invalid_token"');
    for (const url of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) expect((await get(url)).json()).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
    expect((await get("/.well-known/oauth-authorization-server")).json()).toMatchObject({ issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/oauth/authorize`, token_endpoint: `${ORIGIN}/oauth/token`,
      code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true });
    for (const url of ["/.well-known/openid-configuration", "/oauth/token", "/oauth/register"]) expect((await get(url)).statusCode, url).toBe(404);
    expect((await get("/.well-known/oauth-authorization-server", { host: "evil.example" })).statusCode).toBe(403);
  });
});

describe("the person's choice", () => {
  it("shows who asks, and sends the answer back with state and issuer", async () => {
    const { code_challenge } = pkce();
    expect((await andy.call("POST", "/oauth/check", requestFor(code_challenge))).body).toEqual({ name: "Claude", host: "claude.example", returnsTo: "claude.example", local: false });
    expect((await andy.call("POST", "/oauth/check", requestFor(code_challenge, { redirect_uri: "http://localhost:3118/callback" }))).body).toMatchObject({ returnsTo: "localhost:3118", local: true });
    const { url } = await approve();
    expect([url!.origin + url!.pathname, url!.searchParams.get("state"), url!.searchParams.get("iss")]).toEqual([BACK, "s 1&", ORIGIN]);
    const no = new URL((await andy.call("POST", "/oauth/refuse", { request: requestFor(code_challenge) })).body.url);
    expect(Object.fromEntries(no.searchParams)).toEqual({ error: "access_denied", state: "s 1&", iss: ORIGIN });
  });

  it("refuses requests that are not safe, without sending the browser anywhere", async () => {
    const { code_challenge } = pkce();
    for (const bad of [{ redirect_uri: "https://evil.example/callback" }, { redirect_uri: undefined }, { client_id: "claude" }, { client_id: undefined }, { response_type: "token" }, { code_challenge_method: "plain" }, { code_challenge_method: undefined },
      { code_challenge: undefined }, { code_challenge: "short" }, { resource: "https://other.example/mcp" }, { resource: ORIGIN }]) {
      const request = requestFor(code_challenge, bad);
      for (const [url, body] of [["/oauth/check", request], ["/oauth/approve", { request, vaultId, ...choice }], ["/oauth/refuse", { request }]] as const) {
        const reply = await andy.call("POST", url, body);
        expect(reply.status, `${url} ${JSON.stringify(bad)}`).toBe(400);
        expect(reply.body.url).toBeUndefined();
      }
    }
  });

  it("needs someone who is signed in on this site, and gives no more than they have", async () => {
    const { code_challenge } = pkce();
    const body = { request: requestFor(code_challenge), vaultId, ...choice };
    const send = (headers: object) => app.inject({ method: "POST", url: "/api/oauth/approve", headers: { host: "notes.example.com", ...headers }, payload: body });
    expect((await send({ origin: ORIGIN })).statusCode).toBe(401);
    expect((await send({ cookie: andy.cookie })).statusCode).toBe(403);
    expect((await send({ cookie: andy.cookie, origin: "https://evil.example" })).statusCode).toBe(403);
    const sam = await signIn(server, "sam");
    expect((await approve({}, {}, sam)).reply.status).toBe(404);
    accounts.share(userId, vaultId, "sam", "read");
    expect((await approve({ access: "edit" }, {}, sam)).reply.status).toBe(403);
    expect((await approve({ files: true })).reply.status).toBe(400);
    const { code, verifier } = await approve({}, {}, sam);
    accounts.unshare(userId, vaultId, accounts.users().find((u) => u.username === "sam")!.id);
    expect(await swap(code, verifier)).toMatchObject(invalid); // lost access in between
  });
});

describe("the official MCP client", () => {
  it("finds its way from the address alone, and renews by itself", async () => {
    // Every request goes to this server, whatever the port, with the public name.
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(url.origin).toBe(ORIGIN);
      const reply = await app.inject({ method: request.method as "POST", url: url.pathname + url.search, headers: { ...Object.fromEntries(request.headers), host: "notes.example.com" }, payload: Buffer.from(await request.arrayBuffer()) });
      return new Response([204, 304].includes(reply.statusCode) ? null : new Uint8Array(reply.rawPayload), { status: reply.statusCode, headers: Object.entries(reply.headers).map(([k, v]) => [k, String(v)] as [string, string]) });
    };
    const saved: { tokens?: any; verifier?: string; asked?: URL; client?: any } = {};
    const authProvider = { redirectUrl: BACK, clientMetadataUrl: ID, clientMetadata: { client_name: "Claude", redirect_uris: [BACK] }, clientInformation: () => saved.client, saveClientInformation: (c: unknown) => { saved.client = c; },
      tokens: () => saved.tokens, saveTokens: (t: unknown) => { saved.tokens = t; }, redirectToAuthorization: (url: URL) => { saved.asked = url; }, saveCodeVerifier: (v: string) => { saved.verifier = v; }, codeVerifier: () => saved.verifier! };
    const connectClient = async () => { const client = new Client({ name: "test", version: "1" }); const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), { authProvider: authProvider as any, fetch: fetch as any }); return { client, transport, done: client.connect(transport) }; };
    const first = await connectClient();
    await expect(first.done).rejects.toThrow();
    expect(saved.asked!.origin + saved.asked!.pathname).toBe(`${ORIGIN}/oauth/authorize`);
    const { body } = await andy.call("POST", "/oauth/approve", { request: Object.fromEntries(saved.asked!.searchParams), vaultId, ...choice });
    await first.transport.finishAuth(new URL(body.url).searchParams);
    const second = await connectClient();
    await second.done;
    expect((await second.client.listTools()).tools.map((t) => t.name)).toEqual(["list_tree", "search_notes", "read_note", "get_note_outline", "get_note_links", "recent_changes", "get_note_history", "compare_revisions"]);
    const before = saved.tokens.access_token;
    saved.tokens = { ...saved.tokens, access_token: "bmo_expired" };
    expect((await second.client.listTools()).tools).toHaveLength(8);
    expect(saved.tokens.access_token).not.toBe(before);
    expect(grant(saved.tokens.access_token)).not.toBeNull();
    await second.client.close();
  });
});

describe("tokens", () => {
  it("opens the chosen vault with the chosen rights, for a real MCP client", async () => {
    const { code, verifier } = await approve({ access: "edit", files: true });
    const reply = await swap(code, verifier);
    expect(reply).toMatchObject({ status: 200, body: { token_type: "Bearer", expires_in: 3600, scope: "vault" }, headers: { "cache-control": "no-store" } });
    expect(grant(reply.body.access_token)).toMatchObject({ vaultId, userId, tokenName: "Claude", access: "edit", files: true });
    expect(grant(reply.body.refresh_token)).toBeNull();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${reply.body.access_token}` } } }));
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("delete_item");
    expect(JSON.stringify(await client.callTool({ name: "read_note", arguments: { path: "A.md" } }))).toContain("hello");
    await client.close();
    const { tokens } = (await andy.call("GET", "/tokens")).body;
    const info = tokens.find((t: { client: string | null; files: boolean }) => t.client === ID && t.files);
    expect(info).toMatchObject({ name: "Claude", vaultId, access: "edit" });
    expect(JSON.stringify(tokens)).not.toContain("connection:");
    expect((await andy.call("DELETE", `/tokens/${info.id}`)).status).toBe(204);
    expect(grant(reply.body.access_token)).toBeNull();
    expect(await renew(reply.body.refresh_token)).toMatchObject(invalid);
  });

  it("swaps a code once, only for the app that asked, and only with its secret", async () => {
    for (const more of [{ code_verifier: pkce().verifier } as Record<string, string>, { code_verifier: "short" }, { client_id: "https://evil.example/client" }, { redirect_uri: "http://localhost/callback" }]) {
      const { code, verifier } = await approve();
      expect(await swap(code, verifier, more), JSON.stringify(more)).toMatchObject(invalid);
      expect(await swap(code, verifier), "a wrong try uses the code up").toMatchObject(invalid);
    }
    const { code, verifier } = await approve();
    expect(await swap(code, verifier, { resource: "https://other.example/mcp" })).toMatchObject({ status: 400, body: { error: "invalid_target" } });
    const { body } = await swap(code, verifier);
    expect(grant(body.access_token)).not.toBeNull();
    expect(await swap(code, verifier)).toMatchObject(invalid);
    expect(grant(body.access_token), "a code used twice was copied").toBeNull();
    const late = await approve();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    try { expect(await swap(late.code, late.verifier)).toMatchObject(invalid); } finally { vi.useRealTimers(); }
  });

  it("renews, ends old tokens, and ends everything when an old refresh token comes back", async () => {
    const first = await connect();
    const second = (await renew(first.refresh_token)).body;
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(grant(second.access_token)).not.toBeNull();
    expect(await renew(second.refresh_token, { client_id: "https://evil.example/client" })).toMatchObject(invalid);
    const again = (await renew(first.refresh_token)).body; // an answer was lost, or two requests went at once
    expect(grant(again.access_token)).not.toBeNull();
    const at = (ms: number) => Date.now() + ms;
    expect(accounts.findGrant(`Bearer ${second.access_token}`, at(59 * 60_000))).not.toBeNull();
    expect(accounts.findGrant(`Bearer ${second.access_token}`, at(61 * 60_000))).toBeNull();
    const third = accounts.refresh(second.refresh_token, ID, at(2 * 3_600_000))!;
    expect(accounts.findGrant(`Bearer ${third.access}`, at(2 * 3_600_000))).not.toBeNull();
    expect(accounts.refresh(first.refresh_token, ID, at(2 * 3_600_000))).toBeNull();
    expect(accounts.findGrant(`Bearer ${third.access}`, at(2 * 3_600_000))).toBeNull();
    expect(accounts.refresh(third.refresh, ID, at(2 * 3_600_000))).toBeNull();
  });

  it("ends the connection when a copy made at once is used next to the original", async () => {
    const at = (ms: number) => Date.now() + ms;
    const first = await connect();
    const app = accounts.refresh(first.refresh_token, ID, at(0))!;
    const copy = accounts.refresh(first.refresh_token, ID, at(30_000))!;
    const next = accounts.refresh(app.refresh, ID, at(3_600_000))!;
    expect(accounts.findGrant(`Bearer ${next.access}`, at(3_600_000))).not.toBeNull();
    expect(accounts.refresh(copy.refresh, ID, at(3_700_000))).toBeNull();
    expect(accounts.findGrant(`Bearer ${next.access}`, at(3_700_000))).toBeNull();
    // An app that lost an answer goes on with the second one for as long as it likes.
    const lost = await connect();
    accounts.refresh(lost.refresh_token, ID, at(0));
    let kept = accounts.refresh(lost.refresh_token, ID, at(5_000))!;
    for (let hour = 1; hour < 5; hour++) kept = accounts.refresh(kept.refresh, ID, at(hour * 3_600_000))!;
    expect(accounts.findGrant(`Bearer ${kept.access}`, at(4 * 3_600_000))).not.toBeNull();
  });

  it("stops at the end the person chose, when the app stays away, and with the person's access", async () => {
    const DAY = 86_400_000;
    const short = await connect({ days: 1 });
    expect(accounts.refresh(short.refresh_token, ID, Date.now() + DAY + 1000)).toBeNull();
    const idle = await connect({ days: null });
    expect(accounts.refresh(idle.refresh_token, ID, Date.now() + 91 * DAY)).toBeNull();
    const user = await accounts.createUser("kim", PASSWORD);
    accounts.share(userId, vaultId, "kim", "edit");
    const kim = await signIn(server, "kim");
    const { code, verifier } = await approve({ access: "edit" }, {}, kim);
    const { body } = await swap(code, verifier);
    accounts.setDisabled(user.id, true);
    expect(grant(body.access_token)).toBeNull();
    expect(await renew(body.refresh_token)).toMatchObject(invalid);
  });

  it("answers malformed requests in the standard's words", async () => {
    const { code, verifier } = await approve();
    expect(await form({ grant_type: "password", client_id: ID })).toMatchObject({ status: 400, body: { error: "unsupported_grant_type" } });
    expect(await form({ client_id: ID })).toMatchObject({ body: { error: "invalid_request" } });
    expect(await form(`grant_type=authorization_code&client_id=${encodeURIComponent(ID)}&code=${code}&code=x&code_verifier=${verifier}&redirect_uri=${encodeURIComponent(BACK)}`)).toMatchObject({ body: { error: "invalid_request" } });
    expect(await form({ grant_type: "refresh_token", client_id: ID, refresh_token: (await connect()).access_token })).toMatchObject(invalid);
    expect((await form({ grant_type: "refresh_token" }, { origin: "https://evil.example" })).status).toBe(403);
    const json = await app.inject({ method: "POST", url: "/oauth/token", headers: { host: "notes.example.com" }, payload: { grant_type: "refresh_token" } });
    expect(json.statusCode).toBe(415);
    // The rest of the server still takes JSON only.
    expect((await app.inject({ method: "POST", url: "/api/session", headers: { host: "notes.example.com", origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, payload: "username=andy" })).statusCode).toBe(415);
  });
});
