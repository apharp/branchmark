import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Accounts, type Access } from "../../src/server/auth/accounts.ts";
import { hashPassword, verifyPassword } from "../../src/server/auth/passwords.ts";
import { Vaults } from "../../src/server/vault/vaults.ts";
import { bytes, makeSite } from "../helpers/vault.ts";

const PASSWORD = "correct horse battery";
const code = (value: string) => expect.objectContaining({ code: value });

/** Sharing has no public method yet, so tests add the member directly. */
function share(state: string, vaultId: string, userId: string, access: Access) {
  const db = new DatabaseSync(join(state, "app.sqlite"));
  db.prepare("INSERT INTO members (vault_id, user_id, access) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET access = excluded.access").run(vaultId, userId, access);
  db.close();
}

describe("passwords", () => {
  it("salts each hash and checks it", async () => {
    const [a, b] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword(PASSWORD, a)).toBe(true);
    expect(await verifyPassword(`${PASSWORD}!`, a)).toBe(false);
    expect(await verifyPassword("cafe\u0301 au lait now", await hashPassword("caf\u00e9 au lait now"))).toBe(true);
    await expect(hashPassword("too short")).rejects.toEqual(code("INVALID_INPUT"));
  });
});

describe("users", () => {
  it("signs in only active users with the right password", async () => {
    const { accounts, state } = makeSite();
    const user = await accounts.createUser(" Andy ", PASSWORD);
    expect(user.username).toBe("andy");
    expect(await accounts.checkPassword("ANDY", PASSWORD)).toEqual(user);
    expect(await accounts.checkPassword("andy", "wrong password here")).toBeNull();
    expect(await accounts.checkPassword("nobody", PASSWORD)).toBeNull();
    await expect(accounts.createUser("andy", PASSWORD)).rejects.toEqual(code("ALREADY_EXISTS"));
    await expect(accounts.createUser("../andy", PASSWORD)).rejects.toEqual(code("INVALID_INPUT"));
    accounts.setDisabled(user.id, true, { force: true });
    expect(await accounts.checkPassword("andy", PASSWORD)).toBeNull();
    accounts.setDisabled(user.id, false);
    await accounts.setPassword(user.id, "a different password");
    expect(await accounts.checkPassword("andy", PASSWORD)).toBeNull();
    expect(await accounts.checkPassword("andy", "a different password")).toEqual(user);
    await expect(accounts.setPassword("missing", PASSWORD)).rejects.toEqual(code("NOT_FOUND"));
    accounts.close();
    expect(statSync(join(state, "app.sqlite")).mode & 0o777).toBe(0o600);
  });

  it("stores no password or token in readable form, and keeps accounts after a restart", async () => {
    const { accounts, vaults, root, state } = makeSite();
    const user = await accounts.createUser("andy", PASSWORD);
    const vault = await vaults.create(user.id, "Local");
    const { token, info } = accounts.createToken(user.id, vault.id, "Ollama", "read");
    accounts.close();
    const file = readFileSync(join(state, "app.sqlite"), "latin1");
    expect(file).not.toContain(PASSWORD);
    expect(file).not.toContain(token);
    const again = new Accounts(state);
    expect(await again.checkPassword("andy", PASSWORD)).toEqual(user);
    expect(again.findGrant(`Bearer ${token}`)).toEqual({ tokenId: info.id, tokenName: "Ollama", userId: user.id, vaultId: vault.id, access: "read", files: false });
    await new Vaults(again, root, state).open({ userId: user.id }, vault.id, "edit");
    again.close();
  });
});

describe("vaults", () => {
  it("creates separate repositories and never reuses a folder", async () => {
    const { accounts, vaults, root, state } = makeSite();
    const { id: userId } = await accounts.createUser("andy", PASSWORD);
    mkdirSync(join(root, "local-notes"), { recursive: true });
    writeFileSync(join(root, "local-notes", "mine.md"), "keep\n");
    const local = await vaults.create(userId, "Local notes");
    const frontier = await vaults.create(userId, "../Frontier");
    expect(local.folder).toBe(`local-notes-${local.id.slice(0, 8)}`);
    expect(frontier.folder).toBe("frontier");
    expect(readFileSync(join(root, "local-notes", "mine.md"), "utf8")).toBe("keep\n");
    expect(accounts.vaultsFor(userId).map((v) => v.name)).toEqual(["../Frontier", "Local notes"]);

    const vault = await vaults.open({ userId }, frontier.id, "edit");
    expect(await vaults.open({ userId }, frontier.id, "read")).toBe(vault);
    await vault.save({ path: "a.md", expected: null, bytes: bytes("a\n"), actor: { kind: "web", name: "andy", userId } });
    const git = (folder: string, ...args: string[]) => execFileSync("git", args, { cwd: join(root, folder) }).toString();
    expect(git(frontier.folder, "log", "-1", "--format=%B")).toContain(`Branchmark-User: ${userId}\n`);
    expect(git(frontier.folder, "rev-list", "--count", "HEAD").trim()).toBe("2");
    expect(git(frontier.folder, "status", "--porcelain")).toBe("");
    expect(git(frontier.folder, "fsck", "--strict")).toBe("");
    await vaults.open({ userId }, local.id, "read");
    expect(git(local.folder, "rev-list", "--count", "HEAD").trim()).toBe("1");
    expect(readdirSync(join(state, "vaults")).sort()).toEqual([frontier.id, local.id].sort());
    accounts.close();
  });

  it("leaves no folder behind when creation fails", async () => {
    const { accounts, vaults, root } = makeSite();
    await expect(vaults.create("missing user", "Orphan")).rejects.toThrow();
    expect(readdirSync(root)).toEqual([]);
    accounts.close();
  });

  it("hides vaults from other users, and limits read-only members and their tokens", async () => {
    const { accounts, vaults, state } = makeSite();
    const andy = await accounts.createUser("andy", PASSWORD);
    const sam = await accounts.createUser("sam", PASSWORD);
    const { id } = await vaults.create(andy.id, "Private");
    expect(accounts.vaultsFor(sam.id)).toEqual([]);
    await expect(vaults.open({ userId: sam.id }, id, "read")).rejects.toEqual(code("NOT_FOUND"));
    expect(() => accounts.createToken(sam.id, id, "Sneaky", "read")).toThrow(code("NOT_FOUND"));

    share(state, id, sam.id, "edit");
    const { token } = accounts.createToken(sam.id, id, "Claude", "edit");
    expect(accounts.findGrant(`Bearer ${token}`)?.access).toBe("edit");
    share(state, id, sam.id, "read");
    expect(accounts.findGrant(`Bearer ${token}`)?.access).toBe("read");
    await vaults.open({ userId: sam.id }, id, "read");
    await expect(vaults.open({ userId: sam.id }, id, "edit")).rejects.toEqual(code("PERMISSION_DENIED"));
    expect(() => accounts.createToken(sam.id, id, "Claude", "edit")).toThrow(code("PERMISSION_DENIED"));

    const [info] = accounts.tokensFor(sam.id);
    expect(() => accounts.revokeToken(andy.id, info!.id)).toThrow(code("NOT_FOUND"));
    accounts.revokeToken(sam.id, info!.id);
    expect(accounts.findGrant(`Bearer ${token}`)).toBeNull();
    accounts.setDisabled(sam.id, true);
    await expect(vaults.open({ userId: sam.id }, id, "read")).rejects.toEqual(code("NOT_FOUND"));
    accounts.close();
  });

  it("holds a token to its own access and vault, even when its user can edit", async () => {
    const { accounts, vaults, state } = makeSite();
    const { id: userId } = await accounts.createUser("andy", PASSWORD);
    const { id } = await vaults.create(userId, "Mine");
    const { id: other } = await vaults.create(userId, "Other");
    const grant = (access: Access) => accounts.findGrant(`Bearer ${accounts.createToken(userId, id, access, access).token}`)!;
    const [reader, editor] = [grant("read"), grant("edit")];
    await vaults.open({ userId }, id, "edit");
    await vaults.open(reader, id, "read");
    await expect(vaults.open(reader, id, "edit")).rejects.toEqual(code("PERMISSION_DENIED"));
    await expect(vaults.open({ ...reader, access: "edit" }, id, "edit")).rejects.toEqual(code("PERMISSION_DENIED"));
    await vaults.open(editor, id, "edit");
    await expect(vaults.open(editor, other, "read")).rejects.toEqual(code("NOT_FOUND"));
    share(state, id, userId, "read"); // a grant from before the change must not keep edit access
    await expect(vaults.open(editor, id, "edit")).rejects.toEqual(code("PERMISSION_DENIED"));
    accounts.revokeToken(userId, editor.tokenId);
    await expect(vaults.open(editor, id, "read")).rejects.toEqual(code("NOT_FOUND"));
    accounts.close();
  });
});
