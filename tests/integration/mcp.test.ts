import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as OldClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as OldTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMcpApp } from "../../src/server/mcp/server.ts";
import { revisionOf } from "../../src/server/vault/vault.ts";
import { bytes, makeSite } from "../helpers/vault.ts";

const { accounts, vaults } = makeSite();
let app: ReturnType<typeof createMcpApp>;
let url: URL;
let userId: string;
let frontier: ReturnType<typeof accounts.createToken>;
let local: ReturnType<typeof accounts.createToken>;

beforeAll(async () => {
  userId = (await accounts.createUser("andy", "correct horse battery")).id;
  const actor = { kind: "web", name: "andy", userId } as const;
  const add = async (name: string, path: string, text: string) => {
    const { id } = await vaults.create(userId, name);
    await (await vaults.open({ userId }, id, "edit")).save({ path, expected: null, bytes: bytes(text), actor });
    return accounts.createToken(userId, id, `${name} model`, "read");
  };
  frontier = await add("Frontier", "Projects/Story Bible.md", "Age: 32\r\n");
  local = await add("Local", "Private.md", "local only\n");
  app = createMcpApp(accounts, vaults);
  await app.listen({ host: "127.0.0.1", port: 0 });
  url = new URL(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp`);
});
afterAll(async () => { await app.close(); accounts.close(); });

const options = (token: string) => ({ requestInit: { headers: { Authorization: `Bearer ${token}` } } });
const info = { name: "test", version: "1" };
const makers = {
  "current SDK client": (token: string) => ({ client: new Client(info), transport: new StreamableHTTPClientTransport(url, options(token)) }),
  "2025-era SDK client": (token: string) => ({ client: new OldClient(info) as unknown as Client, transport: new OldTransport(url, options(token)) as unknown as StreamableHTTPClientTransport }),
};

describe("MCP with an API token", () => {
  for (const [name, make] of Object.entries(makers))
    it(`${name} discovers and calls read_note`, async () => {
      const { client, transport } = make(frontier.token);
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

  it("keeps each token inside its own vault", async () => {
    const read = async (token: string, path: string) => {
      const { client, transport } = makers["current SDK client"](token);
      await client.connect(transport);
      const result = await client.callTool({ name: "read_note", arguments: { path } });
      await client.close();
      return JSON.parse((result.content as { text: string }[])[0]!.text);
    };
    const [a, b, c, d] = await Promise.all([
      read(frontier.token, "Projects/Story Bible.md"), read(local.token, "Private.md"),
      read(frontier.token, "Private.md"), read(local.token, "Projects/Story Bible.md"),
    ]);
    expect(a).toMatchObject({ ok: true, content: "Age: 32\r\n" });
    expect(b).toMatchObject({ ok: true, content: "local only\n" });
    expect(c).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(d).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("refuses missing, wrong and revoked tokens, disabled users and unknown hosts", async () => {
    const status = async (headers: Record<string, string>) =>
      (await app.inject({ method: "POST", url: "/mcp", headers: { host: "localhost", ...headers }, payload: {} })).statusCode;
    const authorization = `Bearer ${frontier.token}`;
    expect(await status({})).toBe(401);
    expect(await status({ authorization: `Bearer bmk_${"A".repeat(43)}` })).toBe(401);
    expect(await status({ authorization, host: "evil.example" })).toBe(403);
    expect(await status({ authorization })).not.toBe(401);
    accounts.setDisabled(userId, true);
    expect(await status({ authorization })).toBe(401);
    accounts.setDisabled(userId, false);
    expect(await status({ authorization })).not.toBe(401);
    accounts.revokeToken(userId, frontier.info.id);
    expect(await status({ authorization })).toBe(401); // T24
    expect(await status({ authorization: `Bearer ${local.token}` })).not.toBe(401);
  });
});
