import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Accounts, VaultInfo } from "../auth/accounts.ts";
import type { LastBackup } from "../backup.ts";
import { VaultError } from "../errors.ts";
import { applyChangeSet, type ChangeSetJson } from "../edits/changeset.ts";
import { editNote, readText } from "../notes.ts";
import { MAX_FILE_BYTES } from "../vault/files.ts";
import type { Nightly } from "../nightly.ts";
import type { Vaults } from "../vault/vaults.ts";
import type { VaultEvent } from "../vault/vault.ts";
import { sendAttachment } from "./attachments.ts";
import { input } from "./input.ts";
import { VERSION } from "../version.ts";
import { userOf } from "./session.ts";

const path = z.string().max(4096);
const id = z.uuid();
const kind = z.enum(["note", "folder", "file"]);
const access = z.enum(["read", "edit"]);
const revision = z.string().max(100);
const commit = z.string().max(64);
const version = z.strictObject({ commit, path });
const count = (max: number, standard: number) => z.coerce.number().int().min(1).max(max).default(standard);
const changes = z.array(z.union([z.number().int().min(0), z.tuple([z.number().int().min(0)], z.string())])).max(100_000);
const outsideChange = z.strictObject({ change: z.enum(["added", "edited", "deleted", "renamed"]), path, from: path.nullable(), blob: z.string().max(64).nullable() });

const HEARTBEAT_MS = 25_000;
/** A browser this far behind is disconnected. It checks everything again when it reconnects. */
const MAX_BEHIND = 1024 * 1024;

/** The web app's API. Every vault route names its vault, and access is checked again on each request. */
export function registerVaultRoutes(api: FastifyInstance, accounts: Accounts, vaults: Vaults, nightly: Nightly | null) {
  const vaultId = (request: FastifyRequest) => input(z.object({ vault: id }), request.params).vault;
  const caller = (request: FastifyRequest) => ({ userId: userOf(request).id });
  const actor = (request: FastifyRequest) => ({ kind: "web", name: userOf(request).username, userId: userOf(request).id }) as const;
  const reader = (request: FastifyRequest) => vaults.open(caller(request), vaultId(request), "read");
  const writer = (request: FastifyRequest) => vaults.open(caller(request), vaultId(request), "edit");

  const me = (request: FastifyRequest) => userOf(request).id;
  const shown = (request: FastifyRequest, { id, name, access, ownerId, ownerName, outside }: VaultInfo) => ({ id, name, access, owner: ownerId === me(request), ownerName, outside });
  api.get("/vaults", async (request) => ({ vaults: accounts.vaultsFor(me(request)).map((v) => shown(request, v)) }));
  api.post("/vaults", async (request, reply) => {
    const { name } = input(z.strictObject({ name: z.string().max(400) }), request.body);
    const made = await vaults.create(userOf(request).id, name);
    return reply.code(201).send(shown(request, made));
  });

  // Existing folders on the server. Only the administrator gets past Vaults here.
  const place = { root: z.coerce.number().int().min(0).max(100).default(0), path: path.default("") };
  api.get("/places", async (request) => vaults.browse(userOf(request).id, input(z.strictObject(place), request.query)));
  api.get("/places/preview", async (request) => vaults.preview(userOf(request).id, input(z.strictObject(place), request.query)));
  api.post("/places/open", async (request, reply) => {
    const { name, copy, ...from } = input(z.strictObject({ ...place, name: z.string().max(400), copy: z.boolean() }), request.body);
    const made = await vaults.adopt(userOf(request).id, { place: from, name, copy });
    return reply.code(201).send(shown(request, made));
  });

  api.get("/tokens", async (request) => ({ tokens: accounts.tokensFor(userOf(request).id) }));
  api.post("/tokens", async (request, reply) => {
    const body = input(z.strictObject({ vaultId: id, name: z.string().max(400), access: access.default("read"), files: z.boolean().default(false), days: z.number().int().min(1).max(3650).nullable().default(null) }), request.body);
    return reply.code(201).send(accounts.createToken(userOf(request).id, body.vaultId, body.name, body.access, body.days, { files: body.files }));
  });
  api.delete("/tokens/:id", async (request, reply) => {
    accounts.revokeToken(userOf(request).id, input(z.object({ id }), request.params).id);
    return reply.code(204).send();
  });

  api.get("/vaults/removed", async (request) => ({ vaults: accounts.removedVaults(me(request)) }));
  api.post("/vaults/removed/:vault", async (request) => shown(request, await vaults.putBack(me(request), vaultId(request))));

  // What only a vault's owner may do. Accounts checks that each time.
  api.register(async (vault) => {
    vault.patch("/", async (request) => {
      const { name, outside, layout } = input(z.strictObject({ name: z.string().max(400).optional(), outside: z.boolean().optional(),
        layout: z.strictObject({ templates: path, daily: path, dailyName: z.string().max(200), dailyTemplate: path.nullable() }).optional() }), request.body);
      if (outside !== undefined) await vaults.setOutside(me(request), vaultId(request), outside);
      return { ...(name !== undefined && { name: accounts.renameVault(me(request), vaultId(request), name) }), ...(outside !== undefined && { outside }), ...(layout && { layout: vaults.setLayout(me(request), vaultId(request), layout) }) };
    });
    vault.delete("/", async (request, reply) => { await vaults.remove(me(request), vaultId(request)); return reply.code(204).send(); });
    vault.get("/members", async (request) => ({ members: accounts.members(me(request), vaultId(request)) }));
    vault.post("/members", async (request) => {
      const body = input(z.strictObject({ username: z.string().max(200), access }), request.body);
      accounts.share(me(request), vaultId(request), body.username, body.access);
      return { members: accounts.members(me(request), vaultId(request)) };
    });
    /** A member may also remove themselves. */
    vault.delete("/members/:id", async (request, reply) => { accounts.unshare(me(request), vaultId(request), input(z.object({ id }), request.params).id); return reply.code(204).send(); });
    vault.get("/remote", async (request) => vaults.remote(me(request), vaultId(request)));
    vault.post("/remote/key", async (request) => ({ publicKey: await vaults.makeRemoteKey(me(request), vaultId(request)) }));
    vault.post("/remote", async (request) => {
      await vaults.turnRemoteOn(me(request), vaultId(request), input(z.strictObject({ url: z.string().max(1000) }), request.body).url);
      return vaults.remote(me(request), vaultId(request));
    });
    vault.post("/remote/push", async (request) => { await vaults.pushRemote(me(request), vaultId(request)); return vaults.remote(me(request), vaultId(request)); });
    vault.delete("/remote", async (request, reply) => { await vaults.turnRemoteOff(me(request), vaultId(request)); return reply.code(204).send(); });
  }, { prefix: "/vaults/:vault" });

  const administrator = (request: FastifyRequest) => { if (!userOf(request).admin) throw new VaultError("PERMISSION_DENIED", "Only an administrator can see how the server is doing."); };
  api.get("/status/nightly", async (request) => { administrator(request); return { nightly: nightly?.status() ?? null }; });
  api.patch("/status/nightly", async (request) => {
    administrator(request);
    const settings = input(z.strictObject({ on: z.boolean(), at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time such as 03:00."), zone: z.string().min(1).max(100), keep: z.number().int().min(1).max(365) }), request.body);
    if (!nightly) throw new VaultError("INVALID_INPUT", "This server cannot make nightly backups.");
    return { nightly: nightly.set(settings) };
  });
  api.get("/status", async (request) => {
    administrator(request);
    const backup = accounts.fact("backup");
    return { version: VERSION, started: new Date(Date.now() - process.uptime() * 1000).toISOString(), backup: backup && JSON.parse(backup) as LastBackup, nightly: nightly?.status() ?? null, users: accounts.users().filter((u) => !u.disabled).length,
      ...await vaults.health(me(request)) };
  });

  api.register(async (vault) => {
    vault.get("/tree", async (request) => (await reader(request)).list(input(z.strictObject({ path: path.default("") }), request.query).path));

    vault.get("/notes", async (request) => {
      const query = input(z.strictObject({ path }), request.query);
      const { revision, text } = await readText(await reader(request), query.path);
      return { path: query.path, revision, content: text };
    });
    vault.post("/notes", async (request, reply) => {
      const body = input(z.strictObject({ path, content: z.string().default("") }), request.body);
      const saved = await (await writer(request)).save({ path: body.path, expected: null, bytes: new TextEncoder().encode(body.content), actor: actor(request) });
      return reply.code(201).send({ path: body.path, revision: saved.revision, commit: saved.commit });
    });
    /** An editor save: CodeMirror's changes since the expected revision, not the whole note. */
    vault.patch("/notes", async (request) => {
      const body = input(z.strictObject({ path, expected: revision, changes }), request.body);
      const { changed, revision: now, commit } = await editNote(await writer(request), { path: body.path, expected: body.expected, actor: actor(request) },
        (original) => ({ bytes: applyChangeSet(original, body.changes as ChangeSetJson), diff: "" }));
      return { path: body.path, changed, revision: now, commit };
    });

    vault.get("/attachments", async (request, reply) => sendAttachment(request, reply, (await (await reader(request)).attachment(input(z.strictObject({ path }), request.query).path)).file));
    vault.get("/attachments/inspect", async (request) => ({ revision: await (await reader(request)).fileRevision(input(z.strictObject({ path }), request.query).path) }));
    // The file itself is the body. Browsers ask before sending this type to another site, as they do for JSON.
    vault.register(async (files) => {
      files.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_FILE_BYTES }, (_, body, done) => done(null, body));
      files.post("/attachments", { bodyLimit: MAX_FILE_BYTES }, async (request, reply) => {
        const { name } = input(z.strictObject({ name: z.string().min(1).max(1000) }), request.query);
        if (!Buffer.isBuffer(request.body)) throw new VaultError("INVALID_INPUT", "Send the file itself.");
        return reply.code(201).send(await (await writer(request)).addFile({ name, bytes: request.body, actor: actor(request) }));
      });
    });

    vault.post("/folders", async (request, reply) => {
      const body = input(z.strictObject({ path }), request.body);
      await (await writer(request)).createFolder(body.path);
      return reply.code(201).send({ path: body.path });
    });
    vault.get("/folders/inspect", async (request) => (await reader(request)).inspect(input(z.strictObject({ path }), request.query).path));

    vault.get("/links", async (request) => {
      const query = input(z.strictObject({ path, to: path.optional() }), request.query);
      return (await reader(request)).linkChanges(query.path, query.to ?? null);
    });
    /** Where wiki links written in a note lead, as paths. Null stands for nowhere. */
    vault.post("/links/resolve", async (request) => {
      const body = input(z.strictObject({ from: path, targets: z.array(path).max(1000) }), request.body);
      return { paths: await (await reader(request)).links.resolve(body.from, body.targets) };
    });
    vault.get("/links/suggest", async (request) => {
      const query = input(z.strictObject({ from: path, q: z.string().max(500).default("") }), request.query);
      return { items: await (await reader(request)).links.suggest(query.from, query.q) };
    });
    vault.get("/links/back", async (request) => (await reader(request)).links.backlinks(input(z.strictObject({ path }), request.query).path));
    vault.get("/links/broken", async (request) => (await reader(request)).links.broken());

    vault.get("/templates", async (request) => vaults.layout(caller(request), vaultId(request)));

    vault.get("/tags", async (request) => (await reader(request)).links.tags());
    vault.get("/tags/notes", async (request) => ({ notes: await (await reader(request)).links.tagged(input(z.strictObject({ tag: z.string().max(1000) }), request.query).tag) }));

    const item = { path, kind, expected: revision };
    vault.post("/move", async (request) => (await writer(request)).move({ ...input(z.strictObject({ ...item, to: path, links: z.boolean().default(true) }), request.body), actor: actor(request) }));
    vault.post("/trash", async (request) => (await writer(request)).trash({ ...input(z.strictObject(item), request.body), actor: actor(request) }));
    vault.get("/trash", async (request) => ({ items: await (await reader(request)).listTrash() }));
    vault.post("/trash/restore", async (request) => (await writer(request)).restoreTrash({ ...input(z.strictObject({ id }), request.body), actor: actor(request) }));

    /** Exactly the items a person was shown, never whatever is there by now. */
    vault.post("/trash/empty", async (request) =>
      vaults.emptyTrash(me(request), vaultId(request), input(z.strictObject({ ids: z.array(id).min(1).max(100_000) }), request.body).ids, actor(request)));

    vault.get("/recent", async (request) => {
      const query = input(z.strictObject({ before: commit.optional(), limit: count(200, 50), source: z.enum(["web", "mcp", "outside"]).optional() }), request.query);
      return (await reader(request)).recent(query);
    });
    vault.post("/recent/undo", async (request) =>
      (await writer(request)).undo({ ...input(z.strictObject({ commit, first: commit.optional(), path: path.optional() }), request.body), actor: actor(request) }));

    vault.get("/search", async (request) => {
      const query = input(z.strictObject({ q: z.string().max(500), folder: path.default(""), limit: count(50, 20), offset: z.coerce.number().int().min(0).max(100_000).default(0) }), request.query);
      return vaults.search(caller(request), vaultId(request), { query: query.q, folder: query.folder, limit: query.limit, offset: query.offset });
    });
    vault.post("/search/rebuild", async (request, reply) => { await vaults.rebuildSearch(caller(request), vaultId(request)); return reply.code(204).send(); });

    vault.get("/history", async (request) => {
      const query = input(z.strictObject({ path, limit: count(500, 100) }), request.query);
      return (await reader(request)).history(query.path, query.limit);
    });
    vault.get("/history/version", async (request) => {
      const query = input(version, request.query);
      const { text } = await readText({ read: async () => ({ bytes: await (await reader(request)).version(query), revision: "" }) }, query.path);
      return { ...query, content: text };
    });
    /** Null stands for no note, and `current` for the note on disk. */
    vault.post("/history/compare", async (request) => {
      const body = input(z.strictObject({ older: version.nullable(), newer: z.union([version, z.strictObject({ current: path })]).nullable() }), request.body);
      return (await reader(request)).compare(body.older, body.newer);
    });
    vault.post("/history/restore", async (request) => {
      const body = input(z.strictObject({ path, expected: revision.nullable(), version }), request.body);
      return (await writer(request)).restoreVersion({ ...body, actor: actor(request) });
    });

    vault.get("/outside", async (request) => (await writer(request)).listOutside());
    vault.post("/outside/accept", async (request) =>
      (await writer(request)).acceptOutside({ ...input(z.strictObject({ changes: z.array(outsideChange).min(1).max(100_000) }), request.body), actor: actor(request) }));
    vault.post("/outside/undo", async (request, reply) => {
      await (await writer(request)).undoOutsideDeletion(input(z.strictObject({ path }), request.body).path);
      return reply.code(204).send();
    });

    registerEvents(vault, async (request, listener) => {
      const [who, id, session] = [caller(request), vaultId(request), request.session!];
      const stop = (await vaults.open(who, id, "read")).subscribe(listener);
      return { stop, allowed: () => accounts.sessionUser(session) !== null && accounts.vaultsFor(who.userId).some((v) => v.id === id) };
    });
  }, { prefix: "/vaults/:vault" });
}

type Subscribe = (request: FastifyRequest, listener: (event: VaultEvent) => void) => Promise<{ stop: () => void; allowed: () => boolean }>;

/** Live change notices as server-sent events. They carry paths and revisions, never note content. */
function registerEvents(api: FastifyInstance, subscribe: Subscribe) {
  const open = new Set<() => void>();
  api.addHook("preClose", async () => { for (const end of open) end(); });
  api.get("/events", async (request, reply) => {
    let end = () => {};
    let connected = false; // a browser loads the current state after connecting, so earlier events are not needed
    const send = (text: string) => {
      if (!connected) return;
      if (!allowed() || reply.raw.writableLength > MAX_BEHIND) end();
      else reply.raw.write(text);
    };
    const { stop, allowed } = await subscribe(request, (event) => send(`event: change\ndata: ${JSON.stringify(event)}\n\n`));
    if (request.raw.destroyed) { stop(); return reply.hijack(); }
    const timer = setInterval(() => send(": still here\n\n"), HEARTBEAT_MS);
    end = () => { open.delete(end); clearInterval(timer); stop(); reply.raw.end(); };
    open.add(end);
    reply.raw.on("close", end);
    reply.hijack();
    const headers = Object.fromEntries(Object.entries(reply.getHeaders()).filter(([, v]) => v !== undefined)) as Record<string, string>;
    reply.raw.writeHead(200, { ...headers, "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
    reply.raw.write(": connected\n\n");
    connected = true;
  });
}
