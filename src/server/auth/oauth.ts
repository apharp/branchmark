import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { VaultError } from "../errors.ts";
import type { Access, Accounts, IssuedTokens } from "./accounts.ts";
import { allowsRedirect, isLoopback, type Client, type ReadClient } from "./clients.ts";

/** What an app sends along when it asks a person to let it in. */
export interface AuthRequest { response_type?: string | undefined; client_id?: string | undefined; redirect_uri?: string | undefined; state?: string | undefined; code_challenge?: string | undefined; code_challenge_method?: string | undefined; resource?: string | undefined; scope?: string | undefined }
export interface Choice { vaultId: string; access: Access; files: boolean; days: number | null }
/** An error in the words of the OAuth standard, for an app and not for a person. */
export class OAuthError extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

interface Code extends Choice { client: Client; redirect: string; challenge: string; userId: string; until: number; /** Set once it was used. */ connection: string | null; used: boolean }

/** What a person allows is chosen on Branchmark's own page, so there is one scope for all of it. */
export const SCOPE = "vault";
const CODE_MS = 60_000;
const MAX_CODES = 1000;
const digest = (text: string) => createHash("sha256").update(text).digest("base64url");
const problem = (message: string) => new VaultError("INVALID_INPUT", message);

/**
 * Lets AI apps in through a page where a person signs in and chooses a vault, following OAuth 2.1 as MCP uses it.
 * An app gets a code for the person's choice, which it swaps for tokens. A connection made this way is kept next to API tokens, and ends in the same ways.
 */
export class OAuth {
  readonly #accounts: Accounts;
  readonly #origin: string;
  readonly #readClient: ReadClient;
  readonly #now: () => number;
  /** By their digest. A restart forgets them, and the app then asks again. */
  readonly #codes = new Map<string, Code>();

  constructor(accounts: Accounts, origin: string, readClient: ReadClient, now = () => Date.now()) { this.#accounts = accounts; this.#origin = origin; this.#readClient = readClient; this.#now = now; }

  get resource() { return `${this.#origin}/mcp`; }
  resourceMetadata() { return { resource: this.resource, authorization_servers: [this.#origin], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "Branchmark" }; }
  serverMetadata() {
    return { issuer: this.#origin, authorization_endpoint: `${this.#origin}/oauth/authorize`, token_endpoint: `${this.#origin}/oauth/token`, response_types_supported: ["code"], response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"], scopes_supported: [SCOPE],
      client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true };
  }

  /** Checks a request before anything is shown. Problems are told to the person, and never sent to an address that the request named. */
  async check(request: AuthRequest): Promise<{ client: Client; redirect: string; challenge: string; local: boolean }> {
    if (!request.client_id || !request.redirect_uri) throw problem("This link is incomplete. Start again in the app.");
    const client = await this.#readClient(request.client_id);
    if (!allowsRedirect(client, request.redirect_uri)) throw problem(`This link would send the answer to an address that does not belong to ${client.host}. Do not go on if you did not start this yourself.`);
    if (request.response_type !== "code") throw problem("The app asked for something that Branchmark does not offer.");
    if (request.code_challenge_method !== "S256" || !/^[\w-]{43}$/.test(request.code_challenge ?? "")) throw problem("The app did not protect its request in the way that Branchmark needs.");
    if (request.resource !== undefined && !this.#isResource(request.resource)) throw problem(`The app wants to open another address. Set it up with ${this.resource}.`);
    return { client, redirect: request.redirect_uri, challenge: request.code_challenge!, local: isLoopback(new URL(request.redirect_uri)) };
  }
  #isResource(given: string) { return URL.canParse(given) && new URL(given).href === this.resource; }

  /** The person said yes. Returns where to send the browser. */
  async approve(userId: string, request: AuthRequest, choice: Choice): Promise<string> {
    const { client, redirect, challenge } = await this.check(request);
    this.#accounts.checkChoice(userId, choice.vaultId, choice.access, choice.files);
    const code = `bmc_${randomBytes(32).toString("base64url")}`;
    const now = this.#now();
    for (const [key, { until }] of this.#codes) if (until <= now) this.#codes.delete(key);
    if (this.#codes.size >= MAX_CODES) throw new VaultError("LIMIT_EXCEEDED", "Too many apps are being connected. Try again in a minute.");
    this.#codes.set(digest(code), { ...choice, client, redirect, challenge, userId, until: now + CODE_MS, connection: null, used: false });
    return this.#answer(redirect, request.state, { code });
  }
  /** The person said no. */
  async refuse(request: AuthRequest): Promise<string> {
    const { redirect } = await this.check(request);
    return this.#answer(redirect, request.state, { error: "access_denied" });
  }
  #answer(redirect: string, state: string | undefined, answer: Record<string, string>) {
    const url = new URL(redirect);
    for (const [name, value] of Object.entries({ ...answer, ...(state !== undefined && { state }), iss: this.#origin })) url.searchParams.set(name, value);
    return url.href;
  }

  /** The app's side: swaps a code or a refresh token for new tokens. */
  token(form: URLSearchParams) {
    const one = (name: string) => { const all = form.getAll(name); if (all.length > 1) throw new OAuthError("invalid_request", `${name} was sent more than once.`); return all[0] || undefined; };
    const need = (name: string) => { const value = one(name); if (!value) throw new OAuthError("invalid_request", `${name} is missing.`); return value; };
    const type = need("grant_type");
    if (type !== "authorization_code" && type !== "refresh_token") throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
    const client = need("client_id");
    const resource = one("resource");
    if (resource !== undefined && !this.#isResource(resource)) throw new OAuthError("invalid_target", `The resource is ${this.resource}.`);
    const tokens = type === "refresh_token" ? this.#accounts.refresh(need("refresh_token"), client, this.#now()) : this.#exchange(need("code"), client, need("redirect_uri"), need("code_verifier"));
    if (!tokens) throw new OAuthError("invalid_grant", "That is not valid any more. Ask the person to connect again.");
    return { access_token: tokens.access, token_type: "Bearer", expires_in: tokens.seconds, refresh_token: tokens.refresh, scope: SCOPE };
  }

  #exchange(given: string, clientId: string, redirect: string, verifier: string): IssuedTokens | null {
    const code = this.#codes.get(digest(given));
    if (!code || code.until <= this.#now()) return null;
    if (code.used) { // someone else has a copy, so neither may keep what it got
      if (code.connection) this.#accounts.endConnection(code.connection);
      return null;
    }
    code.used = true; // also when what follows is wrong, so nobody can keep guessing
    if (code.client.id !== clientId || code.redirect !== redirect || !/^[\w.~-]{43,128}$/.test(verifier) || !timingSafeEqual(Buffer.from(digest(verifier)), Buffer.from(code.challenge))) return null;
    try {
      const { id, tokens } = this.#accounts.connect(code.userId, { ...code, name: code.client.name, client: code.client.id }, this.#now());
      code.connection = id;
      return tokens;
    } catch (error) {
      if (error instanceof VaultError) return null; // the person lost access to the vault meanwhile
      throw error;
    }
  }
}
