import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as OldClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as OldTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMcpApp, createToken, type TokenRecord } from "../../src/server/mcp/server.ts";
import { Vault, revisionOf } from "../../src/server/vault/vault.ts";
import { bytes, makeVault } from "../helpers/vault.ts";

const v = makeVault({ "Projects/Story Bible.md": "Age: 32\r\n" });
const { token, record } = createToken("Test client", "read");
const records: TokenRecord[] = [record];
let app: ReturnType<typeof createMcpApp>;
let url: URL;

beforeAll(async () => {
  app = createMcpApp(await Vault.open(v.root, v.state), () => records);
  await app.listen({ host: "127.0.0.1", port: 0 });
  url = new URL(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp`);
});
afterAll(() => app.close());

const options = { requestInit: { headers: { Authorization: `Bearer ${token}` } } };
const info = { name: "test", version: "1" };
const makers = {
  "current SDK client": () => ({ client: new Client(info), transport: new StreamableHTTPClientTransport(url, options) }),
  "2025-era SDK client": () => ({ client: new OldClient(info) as unknown as Client, transport: new OldTransport(url, options) as unknown as StreamableHTTPClientTransport }),
};

describe("MCP with an API token", () => {
  for (const [name, make] of Object.entries(makers))
    it(`${name} discovers and calls read_note`, async () => {
      const { client, transport } = make();
      await client.connect(transport);
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["read_note"]);
      const call = async (path: string) => {
        const result = await client.callTool({ name: "read_note", arguments: { path } });
        return JSON.parse((result.content as { text: string }[])[0]!.text);
      };
      expect(await call("Projects/Story Bible.md")).toEqual({ ok: true, path: "Projects/Story Bible.md", revision: revisionOf(bytes("Age: 32\r\n")), content: "Age: 32\r\n" });
      expect(await call("../secret.md")).toMatchObject({ ok: false, code: "PATH_INVALID" });
      await client.close();
    });

  it("refuses missing, wrong and revoked tokens, and unknown hosts", async () => {
    const status = async (headers: Record<string, string>) =>
      (await app.inject({ method: "POST", url: "/mcp", headers: { host: "localhost", ...headers }, payload: {} })).statusCode;
    expect(await status({})).toBe(401);
    expect(await status({ authorization: `Bearer bmk_${"A".repeat(43)}` })).toBe(401);
    expect(await status({ authorization: `Bearer ${token}`, host: "evil.example" })).toBe(403);
    expect(await status({ authorization: `Bearer ${token}` })).not.toBe(401);
    records.length = 0;
    expect(await status({ authorization: `Bearer ${token}` })).toBe(401); // T24
    records.push(record);
  });
});
