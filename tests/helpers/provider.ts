import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const b64 = (value: object | Buffer) => (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))).toString("base64url");

/** A small OpenID Connect provider for a public client. Whoever visits is signed in at once as `subject`. */
export async function makeProvider() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const wrong = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const codes = new Map<string, URLSearchParams>();
  const provider = { issuer: "", subject: "person-1", /** Break one thing in the next answer. */ spoil: "" as "" | "nonce" | "audience" | "signature" | "expired", close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
  const server = createServer(async (request, reply) => {
    const url = new URL(request.url!, provider.issuer);
    const json = (body: object, status = 200) => reply.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/.well-known/openid-configuration") return json({ issuer: provider.issuer, authorization_endpoint: `${provider.issuer}/authorize`, token_endpoint: `${provider.issuer}/token`, jwks_uri: `${provider.issuer}/jwks`,
      response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
    if (url.pathname === "/jwks") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "1", alg: "RS256", use: "sig" }] });
    if (url.pathname === "/authorize") {
      const code = randomBytes(16).toString("hex");
      codes.set(code, url.searchParams);
      const back = new URL(url.searchParams.get("redirect_uri")!);
      back.search = String(new URLSearchParams({ code, state: url.searchParams.get("state")! }));
      return reply.writeHead(302, { location: back.href }).end();
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body);
    const asked = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (!asked || proof !== asked.get("code_challenge") || form.get("redirect_uri") !== asked.get("redirect_uri") || form.get("client_id") !== asked.get("client_id")) return json({ error: "invalid_grant" }, 400);
    const now = Math.floor(Date.now() / 1000) - (provider.spoil === "expired" ? 7200 : 0);
    const text = `${b64({ alg: "RS256", kid: "1" })}.${b64({ iss: provider.issuer, sub: provider.subject, aud: provider.spoil === "audience" ? "someone-else" : asked.get("client_id"), nonce: provider.spoil === "nonce" ? "x" : asked.get("nonce"), iat: now, exp: now + 3600 })}`;
    const idToken = `${text}.${b64(sign("sha256", Buffer.from(text), provider.spoil === "signature" ? wrong : privateKey))}`;
    json({ access_token: "a", token_type: "Bearer", expires_in: 3600, id_token: idToken });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  provider.issuer = `http://localhost:${(server.address() as AddressInfo).port}`;
  return provider;
}
