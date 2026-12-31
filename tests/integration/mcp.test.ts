import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Client as OldClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as OldTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { revisionOf } from "../../src/server/vault/vault.ts";
import { bytes, makeServer } from "../helpers/vault.ts";

const { accounts, vaults, app, errors, close, root } = await makeServer();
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
  await app.listen({ host: "127.0.0.1", port: 0 });
  url = new URL(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}/mcp`);
});
afterAll(close);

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
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["list_tree", "search_notes", "read_note"]);
      const call = async (path: string) => {
        const result = await client.callTool({ name: "read_note", arguments: { path } });
        return JSON.parse((result.content as { text: string }[])[0]!.text);
      };
      expect(await call("Projects/Story Bible.md")).toEqual({ ok: true, path: "Projects/Story Bible.md", revision: revisionOf(bytes("Age: 32\r\n")), content: "Age: 32\r\n", start_line: 1, end_line: 1, total_lines: 1, truncated: false });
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
      (await app.inject({ method: "POST", url: "/mcp", headers: { host: "notes.example.com", ...headers }, payload: {} })).statusCode;
    const authorization = `Bearer ${frontier.token}`;
    expect(await status({})).toBe(401);
    expect(await status({ authorization: `Bearer bmk_${"A".repeat(43)}` })).toBe(401);
    expect(await status({ authorization, host: "evil.example" })).toBe(403);
    expect(await status({ authorization, origin: "https://evil.example" })).toBe(403);
    expect(await status({ authorization })).not.toBe(401);
    accounts.setDisabled(userId, true, { force: true });
    expect(await status({ authorization })).toBe(401);
    accounts.setDisabled(userId, false);
    expect(await status({ authorization })).not.toBe(401);
    accounts.revokeToken(userId, frontier.info.id);
    expect(await status({ authorization })).toBe(401); // T24
    expect(await status({ authorization: `Bearer ${local.token}` })).not.toBe(401);
  });
});

describe("MCP editing", () => {
  type Json = Record<string, any>;
  const words = Array.from({ length: 5_000 }, (_, i) => `word${i}`).join(" ").replace(/((?:\S+ ){12})/g, "$1\r\n");
  const story = `\uFEFF# Story\r\n\r\n${words}\r\n\r\n## Characters\r\n\r\nEveryone.\r\n\r\n### Ann\r\n\r\nAge: 32\r\n\r\n## Places\n\nThe sea.\n`;

  async function connect(access: "read" | "edit") {
    const user = await accounts.createUser(`user-${access}-${Math.random().toString(36).slice(2, 8)}`, "correct horse battery");
    const { id, folder } = await vaults.create(user.id, "Writing");
    const actor = { kind: "web", name: user.username, userId: user.id } as const;
    const vault = await vaults.open({ userId: user.id }, id, "edit");
    await vault.save({ path: "Projects/Story.md", expected: null, bytes: bytes(story), actor });
    const token = accounts.createToken(user.id, id, "Claude", access);
    const { client, transport } = makers["current SDK client"](token.token);
    await client.connect(transport);
    const call = async (name: string, args: Json): Promise<Json> => {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]!.text;
      try { return JSON.parse(text); } catch { return { ok: false, text }; }
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: join(root, folder) }).toString();
    return { user, id, vault, actor, token, client, call, git, disk: (path: string) => readFileSync(join(root, folder, path), "utf8"), commits: () => Number(git("rev-list", "--count", "HEAD")) };
  }

  it("finds a long note, reads one section and changes one line of it", async () => { // T05
    const { call, client, git, disk, commits, user } = await connect("edit");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["list_tree", "search_notes", "read_note", "create_note", "edit_note"]);
    expect(await call("list_tree", {})).toEqual({ ok: true, entries: [{ path: "Projects", kind: "folder" }, { path: "Projects/Story.md", kind: "note" }] });
    const found = await call("search_notes", { query: "everyone age" });
    expect(found.results).toMatchObject([{ path: "Projects/Story.md" }]);
    const read = await call("read_note", { path: "Projects/Story.md", section: ["Characters", "Ann"] });
    expect(read).toMatchObject({ content: "### Ann\r\n\r\nAge: 32\r\n\r\n", truncated: false, revision: found.results[0].revision });
    const edit = { path: "Projects/Story.md", expected_revision: read.revision, operation: "find_replace", find_text: "Age: 32", replacement: "Age: 34" };

    const before = commits();
    const preview = await call("edit_note", { ...edit, dry_run: true });
    expect(preview).toMatchObject({ ok: true, changed: true, dry_run: true, revision: read.revision, matches_replaced: 1 });
    expect(preview).not.toHaveProperty("commit_id");
    expect([disk("Projects/Story.md"), commits()]).toEqual([story, before]);

    const done = await call("edit_note", edit);
    expect(done).toMatchObject({ ok: true, changed: true, previous_revision: read.revision, diff: preview.diff });
    expect(done.diff).toMatch(/^@@ -(\d+),1 \+\1,1 @@\n-Age: 32\n\+Age: 34$/);
    expect(JSON.stringify(done).length).toBeLessThan(700);
    const now = story.replace("Age: 32", "Age: 34");
    expect(disk("Projects/Story.md")).toBe(now);
    expect(done.revision).toBe(revisionOf(bytes(now)));
    expect(commits()).toBe(before + 1);
    expect(git("rev-parse", "HEAD").trim()).toBe(done.commit_id);
    expect(git("show", "--numstat", "--format=", "HEAD").trim()).toBe("1\t1\tProjects/Story.md");
    expect(git("log", "-1", "--format=%s%n%b")).toMatch(new RegExp(`^mcp \\(Claude\\): edit Projects/Story.md\\n[^]*Branchmark-User: ${user.id}`));

    expect(await call("edit_note", edit)).toMatchObject({ ok: false, code: "REVISION_CONFLICT", details: { revision: done.revision } });
    expect((await call("search_notes", { query: '"age 34"' })).results).toHaveLength(1);
    await client.close();
  });

  it("changes nothing when an edit does not fit", async () => { // T06, T21
    const { call, client, disk, commits } = await connect("edit");
    const { revision } = await call("read_note", { path: "Projects/Story.md" });
    const before = commits();
    const edit = (args: Json) => call("edit_note", { path: "Projects/Story.md", expected_revision: revision, ...args });
    expect(await edit({ operation: "find_replace", find_text: "nowhere", replacement: "x" })).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await edit({ operation: "find_replace", find_text: "word1", replacement: "x" })).toMatchObject({ code: "AMBIGUOUS_MATCH" });
    expect(await edit({ operation: "replace_section", heading_path: ["Characters"], content: "x" })).toMatchObject({ code: "PRECONDITION_FAILED", details: { candidates: [["Story", "Characters", "Ann"]] } });
    expect(await edit({ operation: "append" })).toMatchObject({ code: "INVALID_INPUT" });
    expect(await edit({ operation: "append", content: "x", heading_path: ["Ann"] })).toMatchObject({ code: "INVALID_INPUT" });
    expect(await edit({ operation: "find_replace", find_text: "Age: 32", replacement: "Age: 32" })).toMatchObject({ ok: true, changed: false });
    expect([disk("Projects/Story.md"), commits()]).toEqual([story, before]);
    await client.close();
  });

  it("creates notes without replacing any", async () => {
    const { call, client, disk } = await connect("edit");
    expect(await call("create_note", { path: "New/a.md", content: "# A\n" })).toMatchObject({ code: "NOT_FOUND" });
    expect(await call("create_note", { path: "New/a.md", content: "# A\n", create_parents: true })).toMatchObject({ ok: true, commit_id: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(await call("create_note", { path: "New/a.md", content: "other" })).toMatchObject({ code: "ALREADY_EXISTS" });
    expect(await call("create_note", { path: "New/a.md/b.md", content: "x" })).toMatchObject({ code: "PATH_INVALID" }); // T18
    expect(await call("edit_note", { path: "New", expected_revision: "x", operation: "append", content: "x" })).toMatchObject({ code: "PATH_INVALID" });
    expect(await call("create_note", { path: ".git/a.md", content: "x" })).toMatchObject({ code: expect.stringMatching(/PATH_INVALID|NOT_FOUND/) });
    expect(await call("create_note", { path: ".git/a.md", content: "x", create_parents: true })).toMatchObject({ code: "PATH_INVALID" });
    expect(disk("New/a.md")).toBe("# A\n");
    await client.close();
  });

  it("reads long notes in parts and lists folders in pages", async () => {
    const { call, client, vault, actor } = await connect("edit");
    const lines = Array.from({ length: 3_000 }, (_, i) => `line ${i + 1} ${"x".repeat(30)}\n`);
    await vault.save({ path: "Long.md", expected: null, bytes: bytes(lines.join("")), actor });
    await vault.save({ path: "Wide.md", expected: null, bytes: bytes("y".repeat(50_000)), actor });
    let all = "";
    for (let start: number | undefined = 1; start;) {
      const part: Json = await call("read_note", { path: "Long.md", start_line: start });
      expect(part.content.length).toBeLessThanOrEqual(40_000);
      all += part.content;
      start = part.next_line;
    }
    expect(all).toBe(lines.join(""));
    expect(await call("read_note", { path: "Long.md", start_line: 2, end_line: 3 })).toMatchObject({ content: lines.slice(1, 3).join(""), total_lines: 3_000, truncated: false });
    expect(await call("read_note", { path: "Long.md", start_line: 3_001 })).toMatchObject({ code: "INVALID_INPUT" });
    expect(await call("read_note", { path: "Wide.md" })).toMatchObject({ truncated: true, line_truncated: true });
    const seen: string[] = [];
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page: Json = await call("list_tree", { limit: 1, ...(cursor && { cursor }) });
      seen.push(...page.entries.map((e: Json) => e.path));
      cursor = page.next_cursor;
    }
    expect(seen).toEqual(["Projects", "Projects/Story.md", "Long.md", "Wide.md"]);
    expect((await call("list_tree", { depth: 1, path: "Projects" })).entries).toEqual([{ path: "Projects/Story.md", kind: "note" }]);
    expect(await call("list_tree", { cursor: "gone.md" })).toMatchObject({ code: "INVALID_INPUT" });
    await client.close();
  });

  it("gives a read-only token no way to write, and stops a revoked one at once", async () => { // T10, T24
    const { call, client, disk, token, user } = await connect("read");
    const { revision } = await call("read_note", { path: "Projects/Story.md" });
    const tried = await call("edit_note", { path: "Projects/Story.md", expected_revision: revision, operation: "append", content: "x" }).catch((e) => ({ ok: false, text: String(e) }));
    expect(tried).toMatchObject({ ok: false });
    expect(disk("Projects/Story.md")).toBe(story);
    accounts.revokeToken(user.id, token.info.id);
    await expect(call("read_note", { path: "Projects/Story.md" })).rejects.toThrow();
    expect(errors).toEqual([]);
  });
});
