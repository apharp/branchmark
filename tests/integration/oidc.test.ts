import { afterAll, beforeAll, expect, it } from "vitest";
import { makeProvider } from "../helpers/provider.ts";
import { ORIGIN, PASSWORD, makeServer, signIn } from "../helpers/vault.ts";

const HOST = "notes.example.com";
let provider: Awaited<ReturnType<typeof makeProvider>>;
let server: Awaited<ReturnType<typeof makeServer>>;
beforeAll(async () => {
  provider = await makeProvider();
  server = await makeServer(undefined, null, { oidc: { issuer: new URL(provider.issuer), clientId: "branchmark", clientSecret: null, name: "Pocket ID" } });
  await server.accounts.createUser("andy", PASSWORD);
  await server.accounts.createUser("sam", PASSWORD);
});
afterAll(async () => { await server.close(); await provider.close(); });

const pairs = (header: unknown) => [header ?? []].flat().map((c) => String(c).split(";")[0]!).filter((c) => !c.endsWith("="));
/** Goes to the provider and comes back. Returns where the app then sends the browser, and its cookies. */
async function trip(start: { url: string; cookies: string[] }, change: (back: URL, cookies: string[]) => string[] = (_, c) => c) {
  const there = await fetch(start.url, { redirect: "manual" });
  const back = new URL(there.headers.get("location")!);
  expect(back.origin + back.pathname).toBe(`${ORIGIN}/api/oidc/callback`);
  const cookie = change(back, start.cookies).join("; ");
  const reply = await server.app.inject({ url: back.pathname + back.search, headers: { host: HOST, ...(cookie && { cookie }) } });
  expect(reply.statusCode).toBe(303);
  return { to: reply.headers.location, session: pairs(reply.headers["set-cookie"]).find((c) => c.startsWith("__Host-branchmark=")) };
}
async function start() {
  const reply = await server.app.inject({ method: "POST", url: "/api/oidc/start", headers: { host: HOST, origin: ORIGIN } });
  expect(reply.statusCode).toBe(200);
  expect(String(reply.headers["set-cookie"])).toMatch(/^__Host-branchmark-trip=.*HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
  return { url: reply.json().url as string, cookies: pairs(reply.headers["set-cookie"]) };
}
async function connect(username: string) {
  const { call, cookie } = await signIn(server, username);
  expect((await call("POST", "/account/provider", { password: "not the password" })).status).toBe(403);
  const { body, headers } = await call("POST", "/account/provider", { password: PASSWORD });
  return { call, cookie, start: { url: body.url as string, cookies: [cookie, ...pairs(headers["set-cookie"])] } };
}

it("signs in only accounts that a user connected, with their password", async () => {
  expect((await server.app.inject({ url: "/api/setup", headers: { host: HOST } })).json()).toMatchObject({ needed: false, provider: "Pocket ID" });
  expect(await trip(await start())).toEqual({ to: "/?sign-in=unknown", session: undefined });
  const andy = await connect("andy");
  expect((await trip(andy.start)).to).toBe("/?sign-in=connected");
  expect((await andy.call("GET", "/session")).body.user.linked).toBe(true);
  const { to, session } = await trip(await start());
  expect(to).toBe("/");
  expect((await server.app.inject({ url: "/api/session", headers: { host: HOST, cookie: session! } })).json().user.username).toBe("andy");
  // One account there belongs to one user here.
  expect((await trip((await connect("sam")).start)).to).toBe("/?sign-in=taken");

  const { accounts } = server;
  const { id } = accounts.users().find((u) => u.username === "andy")!;
  await accounts.createUser("boss", PASSWORD).then((u) => accounts.setAdmin(u.id, true));
  accounts.setDisabled(id, true);
  expect((await trip(await start())).to).toBe("/?sign-in=unknown");
  accounts.setDisabled(id, false);
  await accounts.setPassword(id, PASSWORD, { reset: true }); // someone else set it, so the connection ends
  expect((await trip(await start())).to).toBe("/?sign-in=unknown");
  expect(server.errors).toEqual([]);
});

it("refuses answers that were forged, replayed, or meant for another browser", async () => {
  server.accounts.link(server.accounts.users().find((u) => u.username === "andy")!.id, provider.issuer, provider.subject);
  expect((await trip(await start(), () => [])).to).toBe("/?sign-in=expired");
  const other = await start();
  expect((await trip(await start(), () => other.cookies)).to).toBe("/?sign-in=failed");
  for (const spoil of ["nonce", "audience", "signature", "expired"] as const) {
    provider.spoil = spoil;
    expect(await trip(await start()), spoil).toEqual({ to: "/?sign-in=failed", session: undefined });
  }
  provider.spoil = "";
  // Connecting ends when the person signs out meanwhile, so it cannot land on someone else.
  const sam = await connect("sam");
  const boss = await signIn(server, "boss");
  expect((await trip(sam.start, (_, cookies) => [boss.cookie, cookies[1]!])).to).toBe("/?sign-in=expired");
  const cancelled = await start();
  const reply = await server.app.inject({ url: `/api/oidc/callback?error=access_denied&state=${new URL(cancelled.url).searchParams.get("state")}`, headers: { host: HOST, cookie: cancelled.cookies.join("; ") } });
  expect(reply.headers.location).toBe("/?sign-in=cancelled");
  expect((await trip(await start())).to).toBe("/");
  server.errors.length = 0; // those above are meant to be logged
});
