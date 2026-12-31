import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { z } from "zod";
import { VaultError } from "../errors.ts";

/** An AI app, as described at the address that is its client ID. */
export interface Client { id: string; name: string; /** The site that vouches for it. */ host: string; redirects: string[] }
export type ReadClient = (id: string) => Promise<Client>;

const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 6_000;
const KEEP_MS = 10 * 60_000;
const MAX_KEPT = 200;

const problem = (message: string) => new VaultError("INVALID_INPUT", message);

const special = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) special.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) special.addSubnet(net, bits, "ipv6");
const global = new BlockList();
global.addSubnet("2000::", 3, "ipv6");
/** Whether an address is on the open internet, and not on this computer or its own network. */
export const isPublic = (ip: string) => (isIP(ip) === 4 ? !special.check(ip, "ipv4") : isIP(ip) === 6 && global.check(ip, "ipv6") && !special.check(ip, "ipv6"));

/** Checks the address that is actually connected to, so a name cannot lead to this computer's own network, not even by changing between two lookups. */
const publicLookup: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error, "", 0);
    if (!found.length || !found.every((a) => isPublic(a.address))) return done(new Error("The name does not lead to a public address."), "", 0);
    if (options.all) done(null, found);
    else done(null, found[0]!.address, found[0]!.family);
  });
};

/** Checks the form of a client ID: an https address with a path, and nothing that could make two of them look alike. */
export function clientUrl(id: string): URL {
  const url = id.length <= 2000 && URL.canParse(id) ? new URL(id) : null;
  if (!url || url.href !== id || url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash || url.pathname === "/" || isIP(url.hostname.replace(/^\[|\]$/g, "")) || !url.hostname.includes("."))
    throw problem("This app did not say who it is in a way that Branchmark accepts. Use an API token for it instead.");
  return url;
}

/** Loads the document. No redirects, nothing large, nothing slow, and only from the open internet. */
const load = (url: URL): Promise<string> => new Promise((resolve, reject) => {
  const call = request(url, { lookup: publicLookup, agent: false, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json", "User-Agent": "mcp-authorization-server" } }, (reply) => {
    if (reply.statusCode !== 200 || !/^application\/([\w.-]+\+)?json\b/i.test(reply.headers["content-type"] ?? "")) { reply.destroy(); return reject(new Error(`It answered ${reply.statusCode}.`)); }
    const parts: Buffer[] = [];
    let size = 0;
    reply.on("data", (part: Buffer) => { size += part.length; if (size > MAX_BYTES) reply.destroy(new Error("It is too large.")); else parts.push(part); });
    reply.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    reply.on("error", reject);
  });
  call.on("error", reject);
  call.end();
});

const shape = z.object({ client_id: z.string(), client_name: z.string().min(1).max(1000), redirect_uris: z.array(z.string().max(2000)).min(1).max(100),
  token_endpoint_auth_method: z.string().optional(), token_endpoint_auth_methods_supported: z.array(z.string()).optional() });

/** Reads what an app says about itself. Only addresses on its own site or on the person's device can receive an answer. */
export function parseClient(url: URL, text: string): Client {
  let json: unknown;
  try { json = JSON.parse(text); } catch { throw problem("The app's description of itself could not be read."); }
  const { success, data } = shape.safeParse(json);
  if (!success || data.client_id !== url.href) throw problem("The app's description of itself is not valid.");
  const methods = data.token_endpoint_auth_methods_supported ?? (data.token_endpoint_auth_method === undefined ? ["none"] : [data.token_endpoint_auth_method]);
  if (!methods.includes("none")) throw problem("This app wants to prove who it is in a way that Branchmark does not support.");
  const redirects = data.redirect_uris.filter((r) => { const to = URL.canParse(r) ? new URL(r) : null; return to !== null && !to.hash && !to.username && !to.password && (isLoopback(to) || (to.protocol === "https:" && to.host === url.host)); });
  const name = data.client_name.normalize("NFC").replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  return { id: url.href, name: [...name].slice(0, 45).join("").trim() || url.host, host: url.host, redirects };
}

/** An app on the person's own device. */
export const isLoopback = (url: URL) => url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

/** Whether the app said it would use this address. Only the port may differ, and only on the person's own device, where apps cannot know it in advance. */
export function allowsRedirect(client: Client, redirect: string): boolean {
  if (client.redirects.includes(redirect)) return true;
  const to = URL.canParse(redirect) ? new URL(redirect) : null;
  if (!to || !isLoopback(to) || to.username || to.password || to.hash) return false;
  to.port = "";
  return client.redirects.some((r) => { const known = new URL(r); if (!isLoopback(known)) return false; known.port = ""; return known.href === to.href; });
}

/** Reads apps' descriptions over the internet, and remembers them for a few minutes. */
export function clientReader(report: (message: string, error: unknown) => void, fetch: (url: URL) => Promise<string> = load): ReadClient {
  const kept = new Map<string, { client: Client; until: number }>();
  return async (id) => {
    const url = clientUrl(id);
    const known = kept.get(id);
    if (known && known.until > Date.now()) return known.client;
    let text;
    try { text = await fetch(url); } catch (error) {
      report(`The description of the app at ${url.host} could not be loaded`, error);
      throw problem(`Branchmark could not check who this app is, because ${url.host} did not answer as expected. Try again later, or use an API token.`);
    }
    const client = parseClient(url, text);
    if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value!);
    kept.set(id, { client, until: Date.now() + KEEP_MS });
    return client;
  };
}
