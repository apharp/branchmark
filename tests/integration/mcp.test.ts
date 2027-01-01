import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["list_tree", "search_notes", "read_note", "get_note_outline", "get_note_links", "recent_changes", "get_note_history", "compare_revisions"]);
      const call = async (path: string) => {
        const result = await client.callTool({ name: "read_note", arguments: { path } });
        return JSON.parse((result.content as { text: string }[])[0]!.text);
      };
      expect(await call("Projects/Story Bible.md")).toEqual({ ok: true, path: "Projects/Story Bible.md", revision: revisionOf(bytes("Age: 32\r\n")), text: "Age: 32\r\n", start_line: 1, end_line: 1, total_lines: 1, truncated: false });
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
    expect(a).toMatchObject({ ok: true, text: "Age: 32\r\n" });
    expect(b).toMatchObject({ ok: true, text: "local only\n" });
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

  async function connect(access: "read" | "edit", files = false) {
    const user = await accounts.createUser(`user-${access}-${Math.random().toString(36).slice(2, 8)}`, "correct horse battery");
    const { id, folder } = await vaults.create(user.id, "Writing");
    const actor = { kind: "web", name: user.username, userId: user.id } as const;
    const vault = await vaults.open({ userId: user.id }, id, "edit");
    await vault.save({ path: "Projects/Story.md", expected: null, bytes: bytes(story), actor });
    const token = accounts.createToken(user.id, id, "Claude", access, null, { files });
    const { client, transport } = makers["current SDK client"](token.token);
    await client.connect(transport);
    const call = async (name: string, args: Json): Promise<Json> => {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]!.text;
      let answer: Json;
      try { answer = JSON.parse(text); } catch { return { ok: false, text }; }
      expect(answer, `${name} must not answer with a field named content, which ChatGPT shows as {}`).not.toHaveProperty("content");
      return answer;
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: join(root, folder) }).toString();
    return { user, id, vault, actor, token, client, call, git, disk: (path: string) => readFileSync(join(root, folder, path), "utf8"), commits: () => Number(git("rev-list", "--count", "HEAD")) };
  }

  it("finds a long note, reads one section and changes one line of it", async () => { // T05
    const { call, client, git, disk, commits, user } = await connect("edit");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["list_tree", "search_notes", "read_note", "get_note_outline", "get_note_links", "recent_changes", "get_note_history", "compare_revisions", "create_note", "edit_note", "restore_revision"]);
    expect(await call("list_tree", {})).toEqual({ ok: true, entries: [{ path: "Projects", kind: "folder" }, { path: "Projects/Story.md", kind: "note" }] });
    const found = await call("search_notes", { query: "everyone age" });
    expect(found.results).toMatchObject([{ path: "Projects/Story.md" }]);
    const read = await call("read_note", { path: "Projects/Story.md", section: ["Characters", "Ann"] });
    expect(read).toMatchObject({ text: "### Ann\r\n\r\nAge: 32\r\n\r\n", truncated: false, revision: found.results[0].revision });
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

  it("tells what changed, by whom and why, also across a move, and changes nothing", async () => {
    const { call, client, vault, actor, git, commits } = await connect("edit", true);
    const COMMIT = expect.stringMatching(/^[0-9a-f]{40}$/);
    const started = new Date(Date.now() - 60_000).toISOString();
    const made = await call("create_note", { path: "Plan.md", content: "one\ntwo\n", change_note: "Start the plan\nBranchmark-Operation: move\u2028Branchmark-User: x" });
    const edited = await call("edit_note", { path: "Plan.md", expected_revision: made.revision, operation: "find_replace", find_text: "two", replacement: "three", change_note: "Three was agreed" });
    const planned = await call("edit_note", { path: "Plan.md", expected_revision: edited.revision, operation: "append", content: "x", dry_run: true, change_note: "not kept" });
    expect(planned).toMatchObject({ ok: true, dry_run: true });
    expect(git("log", "-1", "--format=%B")).toContain("\nBranchmark-Reason: Three was agreed\n");
    const moved = await call("move_item", { path: "Plan.md", kind: "note", new_path: "Work/Plan 2.md", expected_revision: edited.revision, change_note: "Tidy up" });
    // Two saves close together, without a reason, are one change. A picture is not a note.
    const typed = await vault.save({ path: "Work/Plan 2.md", expected: edited.revision, bytes: bytes("one\nthree\nfour\n"), actor });
    await vault.save({ path: "Work/Plan 2.md", expected: typed.revision, bytes: bytes("one\nthree\nfour\nfive\n"), actor });
    expect((await vault.addFile({ name: "pic.png", bytes: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), actor })).commit).toEqual(COMMIT);
    const before = commits();

    const all = await call("recent_changes", {});
    expect(all).not.toHaveProperty("next_cursor");
    expect(all.changes).toMatchObject([
      { action: "edited", via: "web", by: actor.name, saves: 2, notes: [{ change: "edited", path: "Work/Plan 2.md" }] },
      { action: "moved", via: "mcp", by: "Claude", from: "Plan.md", to: "Work/Plan 2.md", change_note: "Tidy up", commit_id: moved.commit_id },
      { action: "edited", change_note: "Three was agreed", commit_id: edited.commit_id, previous_commit_id: made.commit_id },
      { action: "created", change_note: "Start the plan Branchmark-Operation: move Branchmark-User: x", notes: [{ change: "created", path: "Plan.md" }] },
      { action: "created", notes: [{ change: "created", path: "Projects/Story.md" }] }]);
    expect(JSON.stringify(all)).not.toMatch(/branchmark\.invalid|userId/);
    const seen: Json[] = [];
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page: Json = await call("recent_changes", { limit: 1, ...(cursor && { cursor }) });
      expect(page.changes.length).toBeLessThanOrEqual(1);
      seen.push(...page.changes);
      cursor = page.next_cursor;
    }
    expect(seen).toEqual(all.changes);
    expect((await call("recent_changes", { path_prefix: "Work/" })).changes.map((c: Json) => c.action)).toEqual(["edited", "moved"]);
    expect((await call("recent_changes", { path_prefix: "Projects" })).changes).toHaveLength(1);
    expect((await call("recent_changes", { since: started })).changes).toHaveLength(5);
    expect((await call("recent_changes", { before: started })).changes).toEqual([]);
    for (const since of ["yesterday", "2026-13-01", "2026-12-31T10:00"]) expect(await call("recent_changes", { since }), since).toMatchObject({ code: "INVALID_INPUT" });
    expect(await call("recent_changes", { path_prefix: "../x" })).toMatchObject({ code: "PATH_INVALID" });
    expect(await call("recent_changes", { cursor: "0".repeat(40) })).toMatchObject({ code: "NOT_FOUND" });

    const story = await call("get_note_history", { path: "Work/Plan 2.md" });
    expect(story.changes).toMatchObject([{ action: "edited", saves: 2, commit_id: COMMIT }, { action: "moved", from: "Plan.md", change_note: "Tidy up" },
      { action: "edited", path_then: "Plan.md", change_note: "Three was agreed" }, { action: "created", path_then: "Plan.md" }]);
    expect(story.changes[3]).not.toHaveProperty("previous_commit_id");
    const page = await call("get_note_history", { path: "Work/Plan 2.md", limit: 3 });
    expect((await call("get_note_history", { path: "Work/Plan 2.md", limit: 3, cursor: page.next_cursor })).changes).toEqual(story.changes.slice(3));
    expect((await call("get_note_history", { path: "Work/Plan 2.md", before: started })).changes).toEqual([]);
    expect(await call("get_note_history", { path: "None.md" })).toMatchObject({ code: "NOT_FOUND" });

    const compare = (args: Json) => call("compare_revisions", { path: "Work/Plan 2.md", ...args });
    const [last, , change] = story.changes;
    expect(await compare({ older_commit_id: change.previous_commit_id, newer_commit_id: change.commit_id }))
      .toMatchObject({ ok: true, older: { path: "Plan.md" }, newer: { path: "Plan.md" }, diff: "@@ -1,2 +1,2 @@\n one\n-two\n+three\n", truncated: false, same_text: false });
    expect((await compare({ older_commit_id: last.previous_commit_id, newer_commit_id: last.commit_id })).diff).toContain("+four\n+five\n");
    expect((await compare({ older_commit_id: made.commit_id })).diff).toContain("-two\n+three\n+four\n+five\n");
    expect(await compare({ older_commit_id: last.commit_id })).toMatchObject({ same_text: true, diff: "", newer: { current: true } });
    const root = git("rev-list", "--max-parents=0", "HEAD").trim();
    expect(await compare({ older_commit_id: root, newer_commit_id: made.commit_id })).toMatchObject({ older: { path: null }, diff: "@@ -0,0 +1,2 @@\n+one\n+two\n" });
    expect(await compare({ older_commit_id: root, newer_commit_id: root })).toMatchObject({ code: "NOT_FOUND" });
    expect(await compare({ older_commit_id: "0".repeat(40) })).toMatchObject({ code: "NOT_FOUND" });
    expect(await call("compare_revisions", { path: ".git/config.md", older_commit_id: root })).toMatchObject({ code: "PATH_INVALID" });

    // A move and the links it updated stay one change, also at the edge of a page.
    const hub = await call("create_note", { path: "Hub.md", content: "[[Story]]\n" });
    const { revision } = await call("read_note", { path: "Projects/Story.md" });
    await call("move_item", { path: "Projects/Story.md", kind: "note", new_path: "Projects/Tale.md", expected_revision: revision });
    const top = await call("recent_changes", { limit: 1 });
    expect(top.changes).toMatchObject([{ action: "moved", to: "Projects/Tale.md", links_updated_in: ["Hub.md"] }]);
    const under = await call("recent_changes", { limit: 1, cursor: top.next_cursor });
    expect(under.changes).toMatchObject([{ action: "created", commit_id: hub.commit_id }]);
    expect((await call("recent_changes", { limit: 1, cursor: under.next_cursor })).changes).toEqual([all.changes[0]]);

    // Another note under the old name is not mistaken for this one. A deleted note can still be looked up.
    const other = await call("create_note", { path: "Plan.md", content: "another\n" });
    expect((await call("get_note_history", { path: "Plan.md" })).changes).toHaveLength(1);
    await call("delete_item", { path: "Plan.md", kind: "note", expected_revision: other.revision, change_note: "Not needed" });
    const [gone] = (await call("get_note_history", { path: "Plan.md" })).changes;
    expect(gone).toMatchObject({ action: "deleted", change_note: "Not needed" });
    expect(await call("compare_revisions", { path: "Plan.md", older_commit_id: gone.previous_commit_id, newer_commit_id: gone.commit_id })).toMatchObject({ newer: { path: null }, diff: "@@ -1 +0,0 @@\n-another\n" });
    expect(commits()).toBe(before + 5);
    await client.close();
  });

  it("puts a note back as a new change, after a dry run and only if it is unchanged", async () => {
    const { call, client, vault, actor, git, disk, commits, user } = await connect("edit", true);
    const first = "\uFEFFone\r\ntwo\n";
    const made = await vault.save({ path: "Plan.md", expected: null, bytes: bytes(first), actor });
    const edited = await vault.save({ path: "Plan.md", expected: made.revision, bytes: bytes("one\nthree\n"), actor });
    await call("move_item", { path: "Plan.md", kind: "note", new_path: "Work/Plan.md", expected_revision: edited.revision });
    const old = { path: "Work/Plan.md", commit_id: made.commit };
    const before = commits();

    const dry = await call("restore_revision", { ...old, dry_run: true });
    expect(dry).toMatchObject({ ok: true, dry_run: true, changed: true, revision: edited.revision, previous_revision: edited.revision, restored_from: { commit_id: made.commit, path: "Plan.md" } });
    expect(dry.diff).toBe("@@ -1,2 +1,2 @@\n-one\n-three\n+\uFEFFone\r\n+two\n");
    expect(dry).not.toHaveProperty("commit_id");
    expect(await call("restore_revision", old)).toMatchObject({ code: "INVALID_INPUT" });
    for (const dry_run of [true, false]) expect(await call("restore_revision", { ...old, expected_revision: made.revision, dry_run })).toMatchObject({ code: "REVISION_CONFLICT", details: { revision: edited.revision } });
    expect(await call("restore_revision", { ...old, commit_id: "0".repeat(40), dry_run: true })).toMatchObject({ code: "NOT_FOUND" });
    expect(await call("restore_revision", { ...old, commit_id: git("rev-list", "--max-parents=0", "HEAD").trim(), dry_run: true })).toMatchObject({ code: "NOT_FOUND" });
    expect(await call("restore_revision", { ...old, path: "Plan.md" })).toMatchObject({ code: "NOT_FOUND", details: { path: "Work/Plan.md" } });
    expect(await call("restore_revision", { ...old, path: "../Plan.md" })).toMatchObject({ code: "PATH_INVALID" });
    expect(await call("restore_revision", { path: "Work/Plan.md", commit_id: edited.commit, expected_revision: edited.revision })).toMatchObject({ ok: true, changed: false, diff: "" });
    expect([commits(), disk("Work/Plan.md")]).toEqual([before, "one\nthree\n"]);

    const head = git("rev-parse", "HEAD").trim();
    const done = await call("restore_revision", { ...old, expected_revision: dry.revision, change_note: "Two was right" });
    expect(done).toMatchObject({ ok: true, changed: true, revision: made.revision, previous_revision: edited.revision, diff: dry.diff });
    expect(disk("Work/Plan.md")).toBe(first);
    expect(git("rev-parse", "HEAD").trim()).toBe(done.commit_id);
    expect(git("rev-parse", "HEAD^").trim()).toBe(head);
    expect(git("log", "-1", "--format=%B")).toMatch(new RegExp(`^mcp \\(Claude\\): restore Work/Plan.md from ${made.commit.slice(0, 7)}\n[^]*Branchmark-User: ${user.id}`));
    expect((await call("get_note_history", { path: "Work/Plan.md" })).changes[0]).toMatchObject({ action: "restored", change_note: "Two was right", commit_id: done.commit_id });

    // A deleted note comes back from the change before the deletion.
    await call("delete_item", { path: "Work/Plan.md", kind: "note", expected_revision: made.revision });
    const [gone] = (await call("get_note_history", { path: "Work/Plan.md" })).changes;
    expect(await call("restore_revision", { path: "Work/Plan.md", commit_id: gone.commit_id })).toMatchObject({ code: "NOT_FOUND", message: expect.stringContaining("previous_commit_id") });
    const back = { path: "Work/Plan.md", commit_id: gone.previous_commit_id };
    expect(await call("restore_revision", { ...back, expected_revision: made.revision })).toMatchObject({ code: "NOT_FOUND" });
    expect(await call("restore_revision", { ...back, dry_run: true })).toMatchObject({ ok: true, changed: true, brings_back_deleted_note: true, revision: null });
    expect(() => disk("Work/Plan.md")).toThrow();
    expect(await call("restore_revision", back)).toMatchObject({ ok: true, changed: true, previous_revision: null, revision: made.revision });
    expect(disk("Work/Plan.md")).toBe(first);

    const stranger = await connect("edit");
    expect(await stranger.call("restore_revision", { ...old, dry_run: true })).toMatchObject({ code: "NOT_FOUND" });
    expect(await stranger.call("restore_revision", { path: "Projects/Story.md", commit_id: made.commit, dry_run: true })).toMatchObject({ code: "NOT_FOUND" });
    await stranger.client.close();
    await client.close();
  });

  it("lists headings with their place and length, without the text", async () => {
    const { call, client, vault, actor } = await connect("read");
    const outline = await call("get_note_outline", { path: "Projects/Story.md" });
    expect(outline.headings.map((h: Json) => [h.level, h.heading_path])).toEqual([[1, ["Story"]], [2, ["Story", "Characters"]], [3, ["Story", "Characters", "Ann"]], [2, ["Story", "Places"]]]);
    expect(JSON.stringify(outline)).not.toContain("word1");
    for (const { heading_path, start_line, end_line, characters } of outline.headings.slice(1)) { // the first one is the whole note, too long for one answer
      const part = await call("read_note", { path: "Projects/Story.md", section: heading_path });
      expect(part, heading_path.join()).toMatchObject({ start_line, end_line, revision: outline.revision, total_lines: outline.total_lines });
      expect(part.text).toHaveLength(characters);
    }
    expect(outline.headings[0]).toMatchObject({ start_line: 1, end_line: outline.total_lines, characters: outline.total_characters });
    expect(outline.headings[1].characters_without_subsections).toBe("## Characters\r\n\r\nEveryone.\r\n\r\n".length);
    expect(outline.headings[2]).not.toHaveProperty("characters_without_subsections");

    await vault.save({ path: "Plain.md", expected: null, bytes: bytes("```\n# not one\n```\n"), actor });
    expect(await call("get_note_outline", { path: "Plain.md" })).toMatchObject({ ok: true, headings: [], total_headings: 0, total_lines: 3 });
    await vault.save({ path: "Empty.md", expected: null, bytes: bytes(""), actor });
    expect(await call("get_note_outline", { path: "Empty.md" })).toMatchObject({ ok: true, headings: [], total_lines: 0, total_characters: 0 });
    await vault.save({ path: "Many.md", expected: null, bytes: bytes(Array.from({ length: 450 }, (_, i) => `# ${i} ${"h".repeat(i === 7 ? 2_000 : 300)}\n`).join("")), actor });
    const seen: Json[] = [];
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page: Json = await call("get_note_outline", { path: "Many.md", ...(cursor && { cursor }) });
      expect(JSON.stringify(page).length).toBeLessThan(45_000);
      seen.push(...page.headings);
      cursor = page.next_cursor;
    }
    expect(seen.map((h) => h.start_line)).toEqual(Array.from({ length: 450 }, (_, i) => i + 1));
    expect(seen.filter((h) => h.heading_cut).map((h) => h.start_line)).toEqual([8]);
    expect(await call("get_note_outline", { path: "Many.md", cursor: "450" })).toMatchObject({ code: "INVALID_INPUT" });
    expect(await call("get_note_outline", { path: "None.md" })).toMatchObject({ code: "NOT_FOUND" });
    await client.close();
  });

  it("lists links from and to a note, in its own vault only", async () => {
    const { call, client, vault, actor, git } = await connect("read");
    const add = (path: string, text: string) => vault.save({ path, expected: null, bytes: bytes(text), actor });
    await add("Hub.md", "---\nup: \"[[Story]]\"\n---\nSee [[Story#Ann|her]] and [the story](Projects/Story.md).\n\n[[Nowhere]] and [web](https://x.example)\n\n[[nowhere]] `[[Code]]` [folder](Projects)\n");
    await add("Other.md", Array.from({ length: 5 }, (_, i) => `${i} [[Hub]]\n`).join("") + "[[Story]]\n");
    const hub = await call("get_note_links", { path: "Hub.md" });
    expect(hub).toEqual({ ok: true, path: "Hub.md", revision: expect.any(String),
      outgoing: [
        { path: "Projects/Story.md", lines: [{ line: 2, text: 'up: "[[Story]]"' }, { line: 4, text: "See [[Story#Ann|her]] and [the story](Projects/Story.md)." }] },
        { path: null, written: "Nowhere", lines: [{ line: 6, text: "[[Nowhere]] and [web](https://x.example)" }, { line: 8, text: expect.stringContaining("[[nowhere]]") }] },
        { path: "Projects", lines: [{ line: 8, text: expect.any(String) }] }],
      incoming: [{ path: "Other.md", lines: [0, 1, 2].map((i) => ({ line: i + 1, text: `${i} [[Hub]]` })), more_lines: true }] });
    expect(await call("get_note_links", { path: "Projects/Story.md" })).toMatchObject({ outgoing: [], incoming: [{ path: "Hub.md" }, { path: "Other.md" }] });
    const page = await call("get_note_links", { path: "Projects/Story.md", limit: 1 });
    expect(page).toMatchObject({ incoming: [{ path: "Hub.md" }], next_cursor: "1" });
    const last = await call("get_note_links", { path: "Projects/Story.md", limit: 1, cursor: page.next_cursor });
    expect(last).toMatchObject({ incoming: [{ path: "Other.md" }] });
    expect(last).not.toHaveProperty("next_cursor");
    // Another program's change counts at once, for the note that was asked about.
    writeFileSync(join(git("rev-parse", "--show-toplevel").trim(), "Other.md"), "[[Hub]]\n");
    expect((await call("get_note_links", { path: "Other.md" })).outgoing).toEqual([{ path: "Hub.md", lines: [{ line: 1, text: "[[Hub]]" }] }]);
    expect(await call("get_note_links", { path: "None.md" })).toMatchObject({ code: "NOT_FOUND" });
    const stranger = await connect("read");
    expect(await stranger.call("get_note_links", { path: "Hub.md" })).toMatchObject({ code: "NOT_FOUND" });
    expect((await stranger.call("get_note_links", { path: "Projects/Story.md" })).incoming).toEqual([]);
    await stranger.client.close();
    await client.close();
  });

  it("returns a long diff in parts, and shows a vault's history to no other token", async () => {
    const { call, client, vault, actor } = await connect("read");
    const text = Array.from({ length: 3_000 }, (_, i) => `line ${i + 1} ${"x".repeat(30)}\n`).join("");
    const { commit } = await vault.save({ path: "Long.md", expected: null, bytes: bytes(text), actor });
    const [{ previous_commit_id }] = (await call("recent_changes", { limit: 1 })).changes;
    let diff = "";
    for (let start: number | undefined = 1; start;) {
      const part: Json = await call("compare_revisions", { path: "Long.md", older_commit_id: previous_commit_id, newer_commit_id: commit, start_line: start });
      expect(part.diff.length).toBeLessThanOrEqual(40_000);
      diff += part.diff;
      start = part.next_line;
    }
    expect(diff.split("\n").slice(1, -1).map((l) => l.slice(1)).join("\n") + "\n").toBe(text);
    const stranger = await connect("read");
    expect((await stranger.call("recent_changes", {})).changes).toHaveLength(1);
    expect(await stranger.call("recent_changes", { cursor: commit })).toMatchObject({ code: "NOT_FOUND" });
    expect(await stranger.call("get_note_history", { path: "Long.md" })).toMatchObject({ code: "NOT_FOUND" });
    expect(await stranger.call("compare_revisions", { path: "Long.md", older_commit_id: commit })).toMatchObject({ code: "NOT_FOUND" });
    await stranger.client.close();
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
      expect(part.text.length).toBeLessThanOrEqual(40_000);
      all += part.text;
      start = part.next_line;
    }
    expect(all).toBe(lines.join(""));
    expect(await call("read_note", { path: "Long.md", start_line: 2, end_line: 3 })).toMatchObject({ text: lines.slice(1, 3).join(""), total_lines: 3_000, truncated: false });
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

  it("moves and deletes notes and folders, for a token that allows it", async () => {
    const { call, client, vault, actor, disk, commits, user, git, token } = await connect("edit", true);
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name)).toEqual(["list_tree", "search_notes", "read_note", "get_note_outline", "get_note_links", "recent_changes", "get_note_history", "compare_revisions", "create_note", "edit_note", "restore_revision", "create_folder", "move_item", "delete_item"]);
    expect(tools.find((t) => t.name === "delete_item")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    const add = (path: string, text: string) => vault.save({ path, expected: null, bytes: bytes(text), actor });
    await add("Hub.md", "[[Ideas]] and [[Trip]]\n");
    await add("Ideas.md", "x\n");
    await add("Work/Trip.md", "y\n");
    expect(await call("create_folder", { path: "Archive/2026" })).toEqual({ ok: true, path: "Archive/2026" });
    expect(await call("create_folder", { path: "archive" })).toMatchObject({ ok: false, code: "ALREADY_EXISTS" });

    // A note: the revision is needed, a dry run changes nothing, and links follow.
    const { revision } = await call("read_note", { path: "Ideas.md" });
    const before = commits();
    const move = { path: "Ideas.md", kind: "note", new_path: "Archive/2026/Old ideas.md" };
    expect(await call("move_item", move)).toMatchObject({ code: "INVALID_INPUT" });
    expect(await call("move_item", { ...move, expected_revision: "x" })).toMatchObject({ code: "REVISION_CONFLICT" });
    expect(await call("move_item", { ...move, dry_run: true })).toMatchObject({ ok: true, revision, links_change_in: ["Hub.md"], links_not_updated_in: [] });
    for (const new_path of ["../out.md", ".git/x.md", "Ideas.txt"]) for (const dry_run of [true, false]) expect(await call("move_item", { ...move, new_path, dry_run, expected_revision: revision }), new_path).toMatchObject({ code: "PATH_INVALID" });
    expect(await call("move_item", { ...move, new_path: "Hub.md", expected_revision: revision })).toMatchObject({ code: "ALREADY_EXISTS" });
    expect(commits()).toBe(before);
    expect(await call("move_item", { ...move, expected_revision: revision })).toMatchObject({ ok: true, path: "Archive/2026/Old ideas.md", links_updated_in: ["Hub.md"] });
    expect(disk("Hub.md")).toBe("[[Old ideas]] and [[Trip]]\n");
    expect(git("log", "-1", "--format=%s%n%b")).toMatch(new RegExp(`^mcp \\(Claude\\)[^]*Branchmark-User: ${user.id}`));

    // A folder has to be looked at first, and must not have changed since.
    const remove = { path: "Work", kind: "folder" };
    expect(await call("delete_item", remove)).toMatchObject({ code: "INVALID_INPUT", message: expect.stringContaining("dry_run") });
    const seen = await call("delete_item", { ...remove, dry_run: true });
    expect(seen).toMatchObject({ ok: true, notes: 1, folders: 0, other_files: 0, links_break_in: ["Hub.md"] });
    await add("Work/New.md", "z\n");
    expect(await call("delete_item", { ...remove, expected_revision: seen.revision })).toMatchObject({ code: "REVISION_CONFLICT" });
    const again = await call("delete_item", { ...remove, dry_run: true });
    expect(await call("delete_item", { ...remove, expected_revision: again.revision })).toMatchObject({ ok: true, in_trash: true });
    expect(() => disk("Work/Trip.md")).toThrow();
    const [item] = await vault.listTrash();
    expect(item).toMatchObject({ path: "Work", deletedBy: "Claude" });

    // Large folders are left to a person.
    mkdirSync(join(root, git("rev-parse", "--show-toplevel").trim().split("/").at(-1)!, "Big"));
    for (let i = 0; i <= 200; i++) writeFileSync(join(root, git("rev-parse", "--show-toplevel").trim().split("/").at(-1)!, `Big/${i}.md`), "");
    const big = await call("delete_item", { path: "Big", kind: "folder", dry_run: true });
    expect(await call("delete_item", { path: "Big", kind: "folder", expected_revision: big.revision })).toMatchObject({ code: "LIMIT_EXCEEDED" });
    expect(await call("move_item", { path: "Big", kind: "folder", new_path: "Bigger", expected_revision: big.revision })).toMatchObject({ code: "LIMIT_EXCEEDED" });

    accounts.revokeToken(user.id, token.info.id);
    await expect(call("delete_item", { path: "Hub.md", kind: "note", dry_run: true })).rejects.toThrow();
    await client.close();
  });

  it("offers those tools only when the token's owner chose them and can still edit", async () => {
    const { client, call, user, id } = await connect("edit");
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("delete_item");
    expect(await call("delete_item", { path: "Projects/Story.md", kind: "note", dry_run: true }).catch(() => "refused")).toBe("refused");
    await client.close();
    expect(() => accounts.createToken(user.id, id, "Odd", "read", null, { files: true })).toThrow("only reads");
    const sam = await accounts.createUser(`sam${Date.now()}`, "correct horse battery");
    accounts.share(user.id, id, sam.username, "edit");
    const { token } = accounts.createToken(sam.id, id, "Claude", "edit", null, { files: true });
    expect(accounts.findGrant(`Bearer ${token}`)).toMatchObject({ access: "edit", files: true });
    accounts.share(user.id, id, sam.username, "read");
    expect(accounts.findGrant(`Bearer ${token}`)).toMatchObject({ access: "read", files: false });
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
