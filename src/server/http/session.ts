import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { createHash, timingSafeEqual } from "node:crypto";
import { SESSION_MS, type Accounts, type User } from "../auth/accounts.ts";
import { VaultError } from "../errors.ts";
import { input } from "./input.ts";

declare module "fastify" {
  interface FastifyRequest { user: User | null; session: string | null }
  interface FastifyContextConfig { public?: boolean }
}

/** The most a request from someone who is not signed in may hold. */
const SMALL = 32 * 1024;
const MAX_WAITING = 20;

/** The signed-in user. Every route has one, except those marked public. */
export const userOf = (request: FastifyRequest) => request.user!;

/**
 * Username and password sign-in. This is the only file that knows how people sign in to the web app,
 * so another provider can be added here later. Everything else only sees `userOf(request)`.
 */
export function registerSignIn(api: FastifyInstance, origin: string, accounts: Accounts, attemptsPerMinute: number, setupCode: string | null) {
  const secure = origin.startsWith("https:");
  // Browsers accept a __Host- cookie only over HTTPS and never share it with other subdomains.
  const name = secure ? "__Host-branchmark" : "branchmark";
  const cookie = (value: string, seconds: number) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure ? "; Secure" : ""}`;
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
    const session = request.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
    request.user = session ? accounts.sessionUser(session) : null;
    request.session = request.user ? session! : null;
    if (!request.user && !request.routeOptions.config.public)
      return reply.code(401).send({ error: { code: "SIGNED_OUT", message: "Sign in first." } });
  });

  api.post("/session", { bodyLimit: SMALL, config: { public: true, rateLimit: { max: attemptsPerMinute, timeWindow: 60_000 } } }, async (request, reply) => {
    const { username, password } = input(z.strictObject({ username: z.string().max(200), password: z.string().max(4096) }), request.body);
    const found = await inTurn(() => accounts.signIn(username, password));
    if (!found) return reply.code(401).send({ error: { code: "WRONG_PASSWORD", message: "That username and password do not match." } });
    if (request.session) accounts.signOut(request.session);
    reply.header("Set-Cookie", cookie(found.session, SESSION_MS / 1000));
    return { user: about(found.user) };
  });
  /** Whether the first user still has to be created. */
  const setup = () => ({ needed: accounts.users().length === 0, code: setupCode !== null });
  api.get("/setup", { config: { public: true } }, async () => setup());
  api.post("/setup", { bodyLimit: SMALL, config: { public: true, rateLimit: { max: attemptsPerMinute, timeWindow: 60_000 } } }, async (request, reply) => {
    const { username, password, code } = input(z.strictObject({ username: z.string().max(200), password: z.string().max(4096), code: z.string().max(200).default("") }), request.body);
    if (!setup().needed) throw new VaultError("ALREADY_EXISTS", "Branchmark is already set up. Sign in instead.");
    if (setupCode !== null && !timingSafeEqual(digest(code.trim().toLowerCase()), digest(setupCode)))
      throw new VaultError("PERMISSION_DENIED", "That setup code is not right. The server prints it when it starts.");
    await inTurn(() => accounts.createUser(username, password, { first: true }));
    const { user, session } = (await accounts.signIn(username, password))!;
    return reply.header("Set-Cookie", cookie(session, SESSION_MS / 1000)).code(201).send({ user: about(user) });
  });
  api.get("/session", async (request) => ({ user: about(userOf(request)) }));
  api.delete("/session", async (request, reply) => {
    accounts.signOut(request.session!);
    return reply.header("Set-Cookie", cookie("", 0)).code(204).send();
  });
}

const about = ({ id, username, admin }: User) => ({ id, username, admin });
const digest = (text: string) => createHash("sha256").update(text).digest();
