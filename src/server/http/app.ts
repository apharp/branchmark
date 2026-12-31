import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { hostHeaderValidation } from "@modelcontextprotocol/fastify";
import type { Accounts } from "../auth/accounts.ts";
import { clientReader, type ReadClient } from "../auth/clients.ts";
import { OAuth } from "../auth/oauth.ts";
import { Oidc } from "../auth/oidc.ts";
import type { Config } from "../config.ts";
import { VaultError, publicError, type ErrorCode } from "../errors.ts";
import { registerMcp } from "../mcp/server.ts";
import type { Nightly } from "../nightly.ts";
import type { Vaults } from "../vault/vaults.ts";
import { registerConsent, registerOAuth } from "./oauth.ts";
import { registerSignIn } from "./session.ts";
import { registerVaultRoutes } from "./vaults.ts";
import { loadWeb } from "./web.ts";

const STATUS: Record<ErrorCode, number> = {
  PATH_INVALID: 400, INVALID_INPUT: 400, PERMISSION_DENIED: 403, NOT_FOUND: 404, ALREADY_EXISTS: 409, REVISION_CONFLICT: 409, REPO_DIRTY: 409,
  LIMIT_EXCEEDED: 413, PRECONDITION_FAILED: 422, AMBIGUOUS_MATCH: 422, UNSUPPORTED_ENCODING: 422, IO_ERROR: 500, REPO_UNSAFE: 503, COMMIT_PENDING: 503,
};
/** Room for the largest note once written as JSON. */
const MAX_BODY = 8 * 1024 * 1024;
const TOO_MANY = "Too many requests. Wait a minute and try again.";

export interface Limits { /** Requests per minute from one address. */ all: number; signIn: number }
export type Report = (message: string, error: unknown) => void;

/** The whole web server: sign-in, the web app's API and MCP. */
export async function createApp(config: Pick<Config, "origin" | "hosts" | "trustedProxies"> & Partial<Pick<Config, "oidc">>, accounts: Accounts, vaults: Vaults,
  report: Report, limits: Limits = { all: 1200, signIn: 10 },
  { web = null, setupCode = null, nightly = null, readClient }: { nightly?: Nightly | null; /** Looks up who an AI app is. */ readClient?: ReadClient | undefined; /** The built web app's folder. */ web?: string | null; /** Asked for when the first user is created. */ setupCode?: string | null } = {}): Promise<FastifyInstance> {
  const app = Fastify({ bodyLimit: MAX_BODY, requestTimeout: 300_000, trustProxy: config.trustedProxies.length ? config.trustedProxies : false });
  app.removeContentTypeParser("text/plain"); // JSON only, which other sites cannot send without asking first

  // Counted before anything else, so that refused requests and pages count too. Only sign-in and tokens have limits of their own as well.
  await app.register(rateLimit, { global: false, max: limits.all, timeWindow: 60_000 });
  const count = app.createRateLimit();
  const checkHost = hostHeaderValidation(config.hosts);
  app.addHook("onRequest", async (request, reply) => {
    reply.headers({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" });
    if (request.routeOptions.url === "/healthz" || request.routeOptions.url === "/readyz") return; // asked for by address, and they reveal nothing
    const counted = await count(request);
    if (!counted.isAllowed && counted.isExceeded) return fail(reply.header("Retry-After", counted.ttlInSeconds), 429, "LIMIT_EXCEEDED", TOO_MANY);
    await (checkHost as (a: typeof request, b: typeof reply) => Promise<void>)(request, reply);
    if (reply.sent) return reply;
    const { origin } = request.headers;
    if (origin !== undefined && origin !== config.origin) return fail(reply, 403, "PERMISSION_DENIED", "Requests from other sites are not allowed.");
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof VaultError) {
      const status = STATUS[error.code];
      if (status >= 500 || error.details.cause) report(`${request.method} ${request.routeOptions.url}`, error);
      return reply.code(status).send({ error: publicError(error) });
    }
    // Fastify's own refusals: bad JSON, too large, too many requests.
    if (error.statusCode === 429) return fail(reply, 429, "LIMIT_EXCEEDED", TOO_MANY);
    if (error.statusCode === 413) return fail(reply, 413, "LIMIT_EXCEEDED", "That is too large.");
    if (error.statusCode && error.statusCode < 500) return fail(reply, error.statusCode, "INVALID_INPUT", "The request could not be read. Send JSON.");
    report(`${request.method} ${request.routeOptions.url}`, error);
    return reply.code(500).send({ error: publicError(error) });
  });
  const sendWeb = web ? await loadWeb(web) : null;
  app.setNotFoundHandler((request, reply) => sendWeb?.(request, reply) ?? fail(reply, 404, "NOT_FOUND", "There is nothing at this address."));

  app.get("/healthz", async () => ({ ok: true }));
  app.get("/readyz", async (_, reply) => {
    try { await vaults.check(); return { ok: true }; } catch (error) { report("Not ready", error); return reply.code(503).send({ ok: false }); }
  });
  const oauth = new OAuth(accounts, config.origin, readClient ?? clientReader(report));
  registerOAuth(app, oauth);
  registerMcp(app, config.origin, accounts, vaults, (error) => report("MCP", error));
  await app.register(async (api) => {
    registerSignIn(api, config.origin, accounts, limits.signIn, setupCode, config.oidc ? new Oidc(config.oidc, config.origin) : null, report);
    registerConsent(api, oauth);
    registerVaultRoutes(api, accounts, vaults, nightly);
  }, { prefix: "/api" });
  return app;
}

const fail = (reply: { code(status: number): { send(body: object): unknown } }, status: number, code: string, message: string) =>
  reply.code(status).send({ error: { code, message } });
