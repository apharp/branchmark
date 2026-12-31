import * as client from "openid-client";
import type { OidcConfig } from "../config.ts";
import { VaultError } from "../errors.ts";

/** What the browser keeps while it is away at the provider. */
export interface Trip { state: string; nonce: string; verifier: string }
/** An account at the provider. The subject never changes, unlike a name or an address. */
export interface Identity { issuer: string; subject: string }

/** Sign-in through any OpenID Connect provider, such as Pocket ID, with an authorization code and PKCE. */
export class Oidc {
  readonly name: string;
  #config: OidcConfig;
  #back: string;
  #found: Promise<client.Configuration> | null = null;

  constructor(config: OidcConfig, origin: string) {
    this.#config = config;
    this.name = config.name;
    this.#back = `${origin}/api/oidc/callback`;
  }

  /** Asks the provider about itself, once it is needed. A failure is tried again next time. */
  #provider(): Promise<client.Configuration> {
    const { issuer, clientId, clientSecret } = this.#config;
    this.#found ??= client.discovery(issuer, clientId, undefined, clientSecret === null ? client.None() : client.ClientSecretBasic(clientSecret),
      { timeout: 10, execute: [client.enableNonRepudiationChecks, ...(issuer.protocol === "http:" ? [client.allowInsecureRequests] : [])] });
    this.#found.catch(() => { this.#found = null; });
    return this.#found;
  }

  async start(): Promise<{ url: string; trip: Trip }> {
    const provider = await this.#provider().catch((cause: unknown) => { throw new VaultError("PRECONDITION_FAILED", `${this.name} cannot be reached, or is not set up right. The server's log says why.`, { cause: String(cause) }); });
    const trip = { state: client.randomState(), nonce: client.randomNonce(), verifier: client.randomPKCECodeVerifier() };
    const url = client.buildAuthorizationUrl(provider, { redirect_uri: this.#back, scope: "openid", state: trip.state, nonce: trip.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(trip.verifier), code_challenge_method: "S256" });
    return { url: url.href, trip };
  }

  /** Checks what the browser brought back. `query` is the callback's query string. */
  async finish(query: string, { state, nonce, verifier }: Trip): Promise<Identity> {
    const tokens = await client.authorizationCodeGrant(await this.#provider(), new URL(`${this.#back}${query}`),
      { expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true });
    const { iss, sub } = tokens.claims()!;
    return { issuer: iss, subject: sub };
  }
}
