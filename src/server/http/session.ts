import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { createHash, timingSafeEqual } from "node:crypto";
import { SESSION_MS, type Accounts, type User } from "../auth/accounts.ts";
import type { Oidc, Trip } from "../auth/oidc.ts";
import { VaultError } from "../errors.ts";
import { input } from "./input.ts";

declare module "fastify" {
  interface FastifyRequest { user: User | null; session: string | null }
  interface FastifyContextConfig { public?: boolean }
}

/** The most a request from someone who is not signed in may hold. */
const SMALL = 32 * 1024;
const MAX_WAITING = 20;
/** How long someone may take at the provider. */
const TRIP_SECONDS = 600;

const password = z.string().max(4096);
const id = z.object({ id: z.uuid() });
const tripShape = z.strictObject({ state: z.string(), nonce: z.string(), verifier: z.string(), /** Set when a signed-in user is connecting an account. */ link: z.uuid().nullable() });

/** The signed-in user. Every route has one, except those marked public. */
export const userOf = (request: FastifyRequest) => request.user!;

/**
 * Signing in with a password or an outside provider, and managing users. This is the only file that knows how people sign in
 * to the web app. Everything else only sees `userOf(request)`.
 */
export function registerSignIn(api: FastifyInstance, origin: string, accounts: Accounts, attemptsPerMinute: number, setupCode: string | null,
  oidc: Oidc | null, report: (message: string, error: unknown) => void) {
  const secure = origin.startsWith("https:");
  // Browsers accept a __Host- cookie only over HTTPS and never share it with other subdomains.
  const name = secure ? "__Host-branchmark" : "branchmark";
  const setCookie = (name: string, value: string, seconds: number) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
  const cookie = (value: string, seconds: number) => setCookie(name, value, seconds);
  const readCookie = (request: FastifyRequest, name: string) => request.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
  /** Hashing uses 64 MB each time, so attempts take turns. */
  let turn: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    // Many addresses at once could otherwise build a queue that locks everyone out.
    if (waiting >= MAX_WAITING) throw new VaultError("LIMIT_EXCEEDED", "Too many people are signing in. Try again in a moment.");
    waiting++;
    const run = turn.then(work).finally(() => { waiting--; });
    turn = run.catch(() => {});
    return run;
  };

  api.decorateRequest("user", null);
  api.decorateRequest("session", null);
  api.addHook("onRequest", async (request, reply) => {
    // Browsers send Origin with every request that can change something. Other sites' origins are already refused.
    if (request.method !== "GET" && request.method !== "HEAD" && request.headers.origin !== origin)
      return reply.code(403).send({ error: { code: "PERMISSION_DENIED", message: "This request did not come from the app." } });
    const session = readCookie(request, name);
    request.user = session ? accounts.sessionUser(session) : null;
    request.session = request.user ? session! : null;
    if (!request.user && !request.routeOptions.config.public)
      return reply.code(401).send({ error: { code: "SIGNED_OUT", message: "Sign in first." } });
  });

  // One person can easily have a whole /48 of IPv6 addresses.
  const attempt = { max: attemptsPerMinute, timeWindow: 60_000, ipv6Subnet: 48 };
  api.post("/session", { bodyLimit: SMALL, config: { public: true, rateLimit: attempt } }, async (request, reply) => {
    const { username, password: given } = input(z.strictObject({ username: z.string().max(200), password }), request.body);
    const found = await inTurn(() => accounts.signIn(username, given));
    if (!found) return reply.code(401).send({ error: { code: "WRONG_PASSWORD", message: "That username and password do not match." } });
    if (request.session) accounts.signOut(request.session);
    reply.header("Set-Cookie", cookie(found.session, SESSION_MS / 1000));
    return { user: about(found.user) };
  });
  /** Whether the first user still has to be created. */
  const setup = () => ({ needed: accounts.users().length === 0, code: setupCode !== null, provider: oidc?.name ?? null });
  api.get("/setup", { config: { public: true } }, async () => setup());
  api.post("/setup", { bodyLimit: SMALL, config: { public: true, rateLimit: attempt } }, async (request, reply) => {
    const { username, password: given, code } = input(z.strictObject({ username: z.string().max(200), password, code: z.string().max(200).default("") }), request.body);
    if (!setup().needed) throw new VaultError("ALREADY_EXISTS", "Branchmark is already set up. Sign in instead.");
    if (setupCode !== null && !timingSafeEqual(digest(code.trim().toLowerCase()), digest(setupCode)))
      throw new VaultError("PERMISSION_DENIED", "That setup code is not right. The server prints it when it starts.");
    await inTurn(() => accounts.createUser(username, given, { first: true }));
    const { user, session } = (await accounts.signIn(username, given))!;
    return reply.header("Set-Cookie", cookie(session, SESSION_MS / 1000)).code(201).send({ user: about(user) });
  });
  api.get("/session", async (request) => ({ user: about(userOf(request)) }));
  api.delete("/session", async (request, reply) => {
    accounts.signOut(request.session!);
    return reply.header("Set-Cookie", cookie("", 0)).code(204).send();
  });

  // Your own account.
  /** Asks for the password again before something that could lock its owner out. */
  const confirm = async (request: FastifyRequest, given: string) => {
    if (!(await inTurn(() => accounts.checkPassword(userOf(request).username, given)))) throw new VaultError("PERMISSION_DENIED", "That is not your present password.");
  };
  api.patch("/account", async (request) => {
    accounts.setSaving(userOf(request).id, input(z.strictObject({ saving: z.enum(["auto", "manual"]) }), request.body).saving);
    return { user: about(accounts.user(userOf(request).id)) };
  });
  api.post("/account/password", { bodyLimit: SMALL, config: { rateLimit: attempt } }, async (request, reply) => {
    const body = input(z.strictObject({ current: password, password }), request.body);
    await confirm(request, body.current);
    await inTurn(() => accounts.setPassword(userOf(request).id, body.password, { keep: request.session }));
    return reply.code(204).send();
  });
  api.delete("/account/provider", async (request, reply) => { accounts.unlink(userOf(request).id); return reply.code(204).send(); });

  // Signing in through the provider. The browser leaves with a cookie that only it holds, and must bring it back with the answer.
  if (oidc) {
    const tripName = secure ? "__Host-branchmark-trip" : "branchmark-trip";
    const leave = async (reply: FastifyReply, link: string | null) => {
      const { url, trip } = await oidc.start();
      return reply.header("Set-Cookie", setCookie(tripName, Buffer.from(JSON.stringify({ ...trip, link })).toString("base64url"), TRIP_SECONDS)).send({ url });
    };
    api.post("/oidc/start", { bodyLimit: SMALL, config: { public: true, rateLimit: attempt } }, async (_, reply) => leave(reply, null));
    api.post("/account/provider", { bodyLimit: SMALL, config: { rateLimit: attempt } }, async (request, reply) => {
      await confirm(request, input(z.strictObject({ password }), request.body).password);
      return leave(reply, userOf(request).id);
    });
    api.get("/oidc/callback", { config: { public: true, rateLimit: { max: attemptsPerMinute * 3, timeWindow: 60_000 } } }, async (request, reply) => {
      const cookies = [setCookie(tripName, "", 0)];
      const back = (result: string) => reply.header("Set-Cookie", cookies).redirect(`/?sign-in=${result}`, 303);
      let trip: Trip & { link: string | null };
      try { trip = tripShape.parse(JSON.parse(Buffer.from(readCookie(request, tripName) ?? "", "base64url").toString())); } catch { return back("expired"); }
      if (trip.link !== null && request.user?.id !== trip.link) return back("expired"); // signed out, or someone else, meanwhile
      let who;
      try { who = await oidc.finish(request.url.slice(request.url.indexOf("?")), trip); } catch (error) {
        if ((error as { error?: unknown }).error === "access_denied") return back("cancelled");
        report("Sign-in provider", error);
        return back("failed");
      }
      if (trip.link !== null) {
        try { accounts.link(trip.link, who.issuer, who.subject); } catch (error) { if (error instanceof VaultError) return back("taken"); throw error; }
        return back("connected");
      }
      const found = accounts.signInLinked(who.issuer, who.subject);
      if (!found) return back("unknown");
      if (request.session) accounts.signOut(request.session);
      cookies.push(cookie(found.session, SESSION_MS / 1000));
      return reply.header("Set-Cookie", cookies).redirect("/", 303);
    });
  }

  // Managing users, for administrators only.
  api.register(async (admin) => {
    admin.addHook("onRequest", async (request) => {
      if (!request.user?.admin) throw new VaultError("PERMISSION_DENIED", "Only an administrator can manage users.");
    });
    const target = (request: FastifyRequest) => input(id, request.params).id;
    const shown = (user: User) => ({ id: user.id, username: user.username, admin: user.admin, disabled: user.disabled, linked: user.linked });
    admin.get("/", async () => ({ users: accounts.users().map(shown) }));
    admin.post("/", { bodyLimit: SMALL }, async (request, reply) => {
      const body = input(z.strictObject({ username: z.string().max(200), password }), request.body);
      return reply.code(201).send(shown(await inTurn(() => accounts.createUser(body.username, body.password))));
    });
    admin.patch("/:id", async (request) => {
      const body = input(z.strictObject({ disabled: z.boolean().optional(), admin: z.boolean().optional() }), request.body);
      const user = accounts.user(target(request));
      if (user.id === userOf(request).id) throw new VaultError("INVALID_INPUT", "Another administrator has to change this for you, so you cannot lock yourself out.");
      if (body.admin !== undefined) accounts.setAdmin(user.id, body.admin);
      if (body.disabled !== undefined) accounts.setDisabled(user.id, body.disabled);
      return shown(accounts.user(user.id));
    });
    admin.post("/:id/password", { bodyLimit: SMALL }, async (request, reply) => {
      const body = input(z.strictObject({ password }), request.body);
      const user = accounts.user(target(request));
      if (user.id === userOf(request).id) throw new VaultError("INVALID_INPUT", "Change your own password under Account.");
      await inTurn(() => accounts.setPassword(user.id, body.password, { reset: true }));
      return reply.code(204).send();
    });
  }, { prefix: "/users" });
}

const about = ({ id, username, admin, saving, linked }: User) => ({ id, username, admin, saving, linked });
const digest = (text: string) => createHash("sha256").update(text).digest();
