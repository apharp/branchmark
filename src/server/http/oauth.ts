import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { OAuthError, type OAuth } from "../auth/oauth.ts";
import { input } from "./input.ts";
import { userOf } from "./session.ts";

const SMALL = 32 * 1024;
const text = z.string().max(4000).optional();
const asked = z.object({ response_type: text, client_id: text, redirect_uri: text, state: text, code_challenge: text, code_challenge_method: text, resource: text, scope: text });

/** What AI apps ask for by themselves, without a person. */
export function registerOAuth(app: FastifyInstance, oauth: OAuth) {
  for (const url of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) app.get(url, async () => oauth.resourceMetadata());
  app.get("/.well-known/oauth-authorization-server", async () => oauth.serverMetadata());
  app.register(async (token) => {
    // Only here, because other sites can send this type without asking first. Nothing here depends on who is signed in.
    token.removeAllContentTypeParsers();
    token.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: SMALL }, (_, body, done) => done(null, new URLSearchParams(body as string)));
    token.post("/oauth/token", { config: { rateLimit: { max: 300, timeWindow: 60_000 } } }, async (request, reply) => {
      reply.header("Pragma", "no-cache");
      try {
        if (!(request.body instanceof URLSearchParams)) throw new OAuthError("invalid_request", "Send a form.");
        return oauth.token(request.body);
      } catch (error) {
        if (!(error instanceof OAuthError)) throw error;
        return reply.code(400).send({ error: error.code, error_description: error.message });
      }
    });
  });
}

/** The page where a signed-in person decides. Part of the web app's API, so other sites cannot call it. */
export function registerConsent(api: FastifyInstance, oauth: OAuth) {
  api.post("/oauth/check", { bodyLimit: SMALL }, async (request) => {
    const { client, redirect, local } = await oauth.check(input(asked, request.body));
    return { name: client.name, host: client.host, returnsTo: new URL(redirect).host, local };
  });
  api.post("/oauth/approve", { bodyLimit: SMALL }, async (request) => {
    const body = input(z.strictObject({ request: asked, vaultId: z.uuid(), access: z.enum(["read", "edit"]), files: z.boolean(), days: z.number().int().min(1).max(3650).nullable() }), request.body);
    return { url: await oauth.approve(userOf(request).id, body.request, { vaultId: body.vaultId, access: body.access, files: body.files, days: body.days }) };
  });
  api.post("/oauth/refuse", { bodyLimit: SMALL }, async (request) => ({ url: await oauth.refuse(input(z.strictObject({ request: asked }), request.body).request) }));
}
