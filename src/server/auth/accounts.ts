import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Layout } from "../../shared/dates.ts";
import { VaultError } from "../errors.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";

export type Access = "read" | "edit";
/** When the web app saves: after a pause in typing, or only when told to. */
export type Saving = "auto" | "manual";
export interface User {
  id: string; username: string; disabled: boolean;
  /** May manage users, see the server's status and open existing folders on the server as vaults. The first user is one. */
  admin: boolean;
  saving: Saving;
  /** Whether an outside account, such as one in Pocket ID, can sign in as this user. */
  linked: boolean;
}
export interface VaultInfo { id: string; name: string; folder: string; ownerId: string; ownerName: string; access: Access; /** Whether edits by other programs are looked for and recorded. */ outside: boolean }
export interface Member { id: string; username: string; access: Access; owner: boolean }
/** Times are ISO dates. A token without an end works until it is revoked. */
export interface TokenInfo { id: string; name: string; vaultId: string; access: Access; /** Whether it may also create folders, move and delete. */ files: boolean; expires: string | null; lastUsed: string | null; /** The address that names the app, when a person let it in on the sign-in page. Null for an API token. */ client: string | null }
/** What an app gets once a person let it in, and again each time it refreshes. */
export interface IssuedTokens { access: string; refresh: string; /** How long the access token works. */ seconds: number }
/** Where copies of a vault's history are sent, and how the last try went. */
export interface RemoteInfo { url: string; /** The last commit that arrived. */ pushed: string | null; pushedAt: string | null; error: string | null; failedAt: string | null }
/** What one API token allows right now. */
export interface Grant { tokenId: string; tokenName: string; userId: string; vaultId: string; access: Access; /** Whether it also allows creating folders, moving and deleting. */ files: boolean }

/** Each step upgrades the database by one version. Never change a released step; add another. */
const STEPS = [`
  CREATE TABLE users (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1))
  ) STRICT;
  CREATE TABLE vaults (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL REFERENCES users(id)
  ) STRICT;
  CREATE TABLE members (
    vault_id TEXT NOT NULL REFERENCES vaults(id), user_id TEXT NOT NULL REFERENCES users(id),
    access TEXT NOT NULL CHECK (access IN ('read', 'edit')), PRIMARY KEY (vault_id, user_id)
  ) STRICT;
  CREATE TABLE tokens (
    id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id), vault_id TEXT NOT NULL REFERENCES vaults(id),
    access TEXT NOT NULL CHECK (access IN ('read', 'edit'))
  ) STRICT;
`, `
  CREATE TABLE sessions (
    hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
  ) STRICT;
`, `
  ALTER TABLE users ADD COLUMN admin INTEGER NOT NULL DEFAULT 0 CHECK (admin IN (0, 1));
  UPDATE users SET admin = 1 WHERE rowid = (SELECT min(rowid) FROM users);
`, `
  ALTER TABLE users ADD COLUMN saving TEXT NOT NULL DEFAULT 'auto' CHECK (saving IN ('auto', 'manual'));
  ALTER TABLE tokens ADD COLUMN expires INTEGER;
  ALTER TABLE tokens ADD COLUMN last_used INTEGER;
  ALTER TABLE vaults ADD COLUMN removed INTEGER;
  CREATE TABLE identities (
    issuer TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL UNIQUE REFERENCES users(id), PRIMARY KEY (issuer, subject)
  ) STRICT;
  CREATE TABLE remotes (
    vault_id TEXT PRIMARY KEY REFERENCES vaults(id), url TEXT NOT NULL,
    pushed TEXT, pushed_at INTEGER, error TEXT, failed_at INTEGER
  ) STRICT;
  CREATE TABLE facts (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`, `
  ALTER TABLE vaults ADD COLUMN outside INTEGER NOT NULL DEFAULT 1 CHECK (outside IN (0, 1));
`, `
  ALTER TABLE vaults ADD COLUMN layout TEXT;
`, `
  ALTER TABLE tokens ADD COLUMN files INTEGER NOT NULL DEFAULT 0 CHECK (files IN (0, 1));
`, `
  ALTER TABLE tokens ADD COLUMN client TEXT;
  CREATE TABLE issued (
    hash TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')), expires INTEGER NOT NULL, used INTEGER
  ) STRICT;
  CREATE INDEX issued_connection ON issued (connection_id);
`, `
  ALTER TABLE issued ADD COLUMN parent TEXT;
`];
/** How long an app that a person let in can use one access token, and how long it may stay away before it has to ask again. */
const ACCESS_MS = 60 * 60_000;
const REFRESH_MS = 90 * 86_400_000;
/** An app may lose an answer or ask twice at once. After this, a refresh token that comes back was copied by someone. */
const REUSE_MS = 60_000;
/** How long a browser stays signed in. */
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

/** How exactly the last use of a token is recorded. */
const USED_MS = 60_000;

const COLUMNS = "u.id, u.username, u.disabled, u.admin, u.saving, EXISTS (SELECT 1 FROM identities i WHERE i.user_id = u.id) AS linked";
interface UserRow { id: string; username: string; disabled: number; admin: number; saving: Saving; linked: number }
const toUser = ({ id, username, disabled, admin, saving, linked }: UserRow): User => ({ id, username, disabled: disabled === 1, admin: admin === 1, saving, linked: linked === 1 });
const cleanUsername = (username: string) => username.normalize("NFKC").trim().toLowerCase();
const date = (time: number | null) => (time === null ? null : new Date(time).toISOString());
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const lower = (a: Access, b: Access): Access => (a === "edit" && b === "edit" ? "edit" : "read");

export function cleanName(name: string) {
  const clean = name.normalize("NFC").trim();
  if (!clean || clean.length > 100 || !clean.isWellFormed() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(clean))
    throw new VaultError("INVALID_INPUT", "Use a name of 1 to 100 characters on one line.");
  return clean;
}

/** Users, who can open which vault, and API tokens. Kept in the state folder, never in a vault. */
export class Accounts {
  #db: DatabaseSync;
  /** Checked when a username is unknown, so both cases take the same time. */
  #decoy = hashPassword(randomBytes(32).toString("hex"));

  constructor(state: string) {
    mkdirSync(state, { recursive: true, mode: 0o700 });
    const file = join(state, "app.sqlite");
    closeSync(openSync(file, "a", 0o600)); // SQLite would create it readable by others
    this.#db = new DatabaseSync(file, { enableForeignKeyConstraints: true, timeout: 5_000 }); // the admin command may be writing
    const { user_version: version } = this.#db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version > STEPS.length) {
      this.#db.close();
      throw new Error("The account database was made by a newer version of Branchmark.");
    }
    if (version < STEPS.length) this.#transaction(() => {
      const { user_version: now } = this.#db.prepare("PRAGMA user_version").get() as { user_version: number }; // another process may have upgraded it
      for (const step of STEPS.slice(now)) this.#db.exec(step);
      this.#db.exec(`PRAGMA user_version = ${STEPS.length}`);
    });
  }

  close() { this.#db.close(); }

  /** With `first`, only works while there are no users at all. */
  async createUser(username: string, password: string, { first = false } = {}): Promise<User> {
    const name = cleanUsername(username);
    if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(name))
      throw new VaultError("INVALID_INPUT", "Use a username of 1 to 32 letters, numbers, dots, dashes or underscores.");
    const id = randomUUID();
    const hash = await hashPassword(password);
    const row = this.#db.prepare(`
      INSERT INTO users (id, username, password, admin) SELECT ?, ?, ?, NOT EXISTS (SELECT 1 FROM users)
      WHERE ? = 0 OR NOT EXISTS (SELECT 1 FROM users) ON CONFLICT (username) DO NOTHING RETURNING admin`).get(id, name, hash, first ? 1 : 0) as { admin: number } | undefined;
    if (!row) throw new VaultError("ALREADY_EXISTS", first ? "Branchmark is already set up. Sign in instead." : "That username is taken.");
    return { id, username: name, disabled: false, admin: row.admin === 1, saving: "auto", linked: false };
  }

  users(): User[] {
    return (this.#db.prepare(`SELECT ${COLUMNS} FROM users u ORDER BY u.username`).all() as unknown as UserRow[]).map(toUser);
  }

  user(userId: string): User {
    const user = this.users().find((u) => u.id === userId);
    if (!user) throw new VaultError("NOT_FOUND", "There is no such user.");
    return user;
  }

  /**
   * Also signs the user out everywhere, except in the browser that is `keep`. API tokens keep working.
   * With `reset`, which is for someone else setting the password, an outside account can no longer sign in either.
   */
  async setPassword(userId: string, password: string, { keep = null, reset = false }: { keep?: string | null; reset?: boolean } = {}) {
    const hash = await hashPassword(password);
    this.#transaction(() => {
      this.#changedOne(this.#db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hash, userId), "user");
      this.#db.prepare("DELETE FROM sessions WHERE user_id = ? AND hash <> ?").run(userId, keep ? digest(keep) : "");
      if (reset) this.unlink(userId);
    });
  }

  setSaving(userId: string, saving: Saving) { this.#changedOne(this.#db.prepare("UPDATE users SET saving = ? WHERE id = ?").run(saving, userId), "user"); }

  setAdmin(userId: string, admin: boolean) {
    this.#transaction(() => {
      this.#changedOne(this.#db.prepare("UPDATE users SET admin = ? WHERE id = ?").run(admin ? 1 : 0, userId), "user");
      this.#assertSomeAdmin();
    });
  }

  /** Someone must always be able to manage the server from the app. */
  #assertSomeAdmin() {
    if (!this.#db.prepare("SELECT 1 FROM users WHERE admin = 1 AND disabled = 0").get())
      throw new VaultError("PRECONDITION_FAILED", "This is the only administrator. Make someone else an administrator first.");
  }

  /** A disabled user is signed out and cannot sign in, and their API tokens stop working until they are enabled again. Only `force` disables the last administrator. */
  setDisabled(userId: string, disabled: boolean, { force = false } = {}) {
    this.#transaction(() => {
      this.#changedOne(this.#db.prepare("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, userId), "user");
      if (disabled) this.#db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
      if (disabled && !force) this.#assertSomeAdmin();
    });
  }

  /** Checks a password and signs in. Returns the secret for the browser's cookie; only its hash is stored. */
  async signIn(username: string, password: string, now = Date.now()): Promise<{ user: User; session: string } | null> {
    const user = await this.checkPassword(username, password);
    return user && { user, session: this.#startSession(user.id, now) };
  }

  #startSession(userId: string, now: number) {
    const session = randomBytes(32).toString("base64url");
    this.#db.prepare("DELETE FROM sessions WHERE expires <= ?").run(now);
    this.#db.prepare("INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)").run(digest(session), userId, now + SESSION_MS);
    return session;
  }

  /** Signs in the user an outside account belongs to. The caller has checked that the account is real. */
  signInLinked(issuer: string, subject: string, now = Date.now()): { user: User; session: string } | null {
    const row = this.#db.prepare(`SELECT ${COLUMNS} FROM users u JOIN identities n ON n.user_id = u.id WHERE n.issuer = ? AND n.subject = ? AND u.disabled = 0`).get(issuer, subject) as UserRow | undefined;
    return row ? { user: toUser(row), session: this.#startSession(row.id, now) } : null;
  }

  /** Lets an outside account sign in as this user, instead of any it had before. */
  link(userId: string, issuer: string, subject: string) {
    this.#transaction(() => {
      const other = this.#db.prepare("SELECT user_id FROM identities WHERE issuer = ? AND subject = ?").get(issuer, subject) as { user_id: string } | undefined;
      if (other && other.user_id !== userId) throw new VaultError("ALREADY_EXISTS", "That account already belongs to another user here.");
      this.unlink(userId);
      this.#db.prepare("INSERT INTO identities (issuer, subject, user_id) VALUES (?, ?, ?)").run(issuer, subject, userId);
    });
  }

  unlink(userId: string) { this.#db.prepare("DELETE FROM identities WHERE user_id = ?").run(userId); }

  signOut(session: string) { this.#db.prepare("DELETE FROM sessions WHERE hash = ?").run(digest(session)); }

  sessionUser(session: string, now = Date.now()): User | null {
    const row = this.#db.prepare(`
      SELECT ${COLUMNS} FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.hash = ? AND s.expires > ? AND u.disabled = 0`).get(digest(session), now) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  /** Null for an unknown user, a wrong password or a disabled user, without saying which. */
  async checkPassword(username: string, password: string): Promise<User | null> {
    const find = () => this.#db.prepare(`SELECT ${COLUMNS}, u.password FROM users u WHERE u.username = ?`)
      .get(cleanUsername(username)) as (UserRow & { password: string }) | undefined;
    const row = find();
    const matches = await verifyPassword(password, row?.password ?? await this.#decoy);
    const now = find(); // the account may have changed while hashing
    if (!row || !matches || !now || now.disabled || now.password !== row.password) return null;
    return toUser(now);
  }

  addVault(id: string, name: string, folder: string, ownerId: string) {
    this.#transaction(() => {
      this.#db.prepare("INSERT INTO vaults (id, name, folder, owner_id) VALUES (?, ?, ?, ?)").run(id, name, folder, ownerId);
      this.#db.prepare("INSERT INTO members (vault_id, user_id, access) VALUES (?, ?, 'edit')").run(id, ownerId);
    });
  }

  /** For server upkeep only. Requests use vaultsFor(). Removed vaults still have their folder on the disk. */
  allVaults(): { id: string; name: string; folder: string; ownerName: string; removed: boolean; outside: boolean }[] {
    return (this.#db.prepare("SELECT v.id, v.name, v.folder, u.username AS ownerName, v.removed, v.outside FROM vaults v JOIN users u ON u.id = v.owner_id ORDER BY v.id").all() as { id: string; name: string; folder: string; ownerName: string; removed: number | null; outside: number }[])
      .map((v) => ({ ...v, removed: v.removed !== null, outside: v.outside === 1 }));
  }

  /** Says where a vault is after it was restored from a backup. */
  setVaultFolder(id: string, folder: string) {
    this.#changedOne(this.#db.prepare("UPDATE vaults SET folder = ? WHERE id = ?").run(folder, id), "vault");
  }

  /** Writes a consistent copy to a new file, without anyone's sign-ins. */
  copyTo(file: string) {
    closeSync(openSync(file, "wx", 0o600));
    this.#db.prepare("VACUUM INTO ?").run(file);
    const copy = new DatabaseSync(file);
    try { copy.exec("DELETE FROM sessions; VACUUM"); } finally { copy.close(); }
  }

  /** The vaults an active user can open. Every access check goes through this query. */
  vaultsFor(userId: string): VaultInfo[] {
    return (this.#db.prepare(`
      SELECT v.id, v.name, v.folder, v.owner_id AS ownerId, o.username AS ownerName, m.access, v.outside FROM members m
      JOIN vaults v ON v.id = m.vault_id JOIN users u ON u.id = m.user_id JOIN users o ON o.id = v.owner_id
      WHERE m.user_id = ? AND u.disabled = 0 AND v.removed IS NULL ORDER BY v.name, v.id`).all(userId) as unknown as (Omit<VaultInfo, "outside"> & { outside: number })[]).map((v) => ({ ...v, outside: v.outside === 1 }));
  }

  vaultFor(userId: string, vaultId: string): VaultInfo {
    const vault = this.vaultsFor(userId).find((v) => v.id === vaultId);
    if (!vault) throw new VaultError("NOT_FOUND", "There is no such vault.");
    return vault;
  }

  /** The vault, if this user owns it. Only the owner decides its name, who can open it and where it is copied to. */
  ownedVault(userId: string, vaultId: string): VaultInfo {
    const vault = this.vaultFor(userId, vaultId);
    if (vault.ownerId !== userId) throw new VaultError("PERMISSION_DENIED", "Only the owner of this vault can do that.");
    return vault;
  }

  /** Changes the name people see. The folder on the disk keeps its name. */
  renameVault(ownerId: string, vaultId: string, name: string): string {
    this.ownedVault(ownerId, vaultId);
    const clean = cleanName(name);
    this.#db.prepare("UPDATE vaults SET name = ? WHERE id = ?").run(clean, vaultId);
    return clean;
  }

  /** Says whether edits by other programs are looked for. Go through Vaults, which tells the open vault. */
  setOutside(ownerId: string, vaultId: string, outside: boolean) {
    this.ownedVault(ownerId, vaultId);
    this.#db.prepare("UPDATE vaults SET outside = ? WHERE id = ?").run(outside ? 1 : 0, vaultId);
  }

  /** Where a vault keeps templates and daily notes, or null when its owner has not chosen. */
  layout(vaultId: string): Layout | null {
    const row = this.#db.prepare("SELECT layout FROM vaults WHERE id = ?").get(vaultId) as { layout: string | null } | undefined;
    return row?.layout ? JSON.parse(row.layout) as Layout : null;
  }
  setLayout(ownerId: string, vaultId: string, layout: Layout) {
    this.ownedVault(ownerId, vaultId);
    this.#db.prepare("UPDATE vaults SET layout = ? WHERE id = ?").run(JSON.stringify(layout), vaultId);
  }

  /** Hides a vault from everyone. Its folder, members and tokens stay as they are, so it can be put back. */
  removeVault(ownerId: string, vaultId: string, now = Date.now()) {
    this.ownedVault(ownerId, vaultId);
    this.#db.prepare("UPDATE vaults SET removed = ? WHERE id = ?").run(now, vaultId);
  }

  removedVaults(ownerId: string): { id: string; name: string; folder: string; removed: string }[] {
    return (this.#db.prepare(`SELECT v.id, v.name, v.folder, v.removed FROM vaults v JOIN users u ON u.id = v.owner_id
      WHERE v.owner_id = ? AND u.disabled = 0 AND v.removed IS NOT NULL ORDER BY v.removed DESC`).all(ownerId) as { id: string; name: string; folder: string; removed: number }[])
      .map((v) => ({ ...v, removed: date(v.removed)! }));
  }

  putVaultBack(ownerId: string, vaultId: string) {
    this.#changedOne(this.#db.prepare("UPDATE vaults SET removed = NULL WHERE id = ? AND owner_id = ? AND removed IS NOT NULL").run(vaultId, ownerId), "removed vault");
  }

  /** Everyone who can open a vault, its owner first. */
  members(ownerId: string, vaultId: string): Member[] {
    this.ownedVault(ownerId, vaultId);
    return (this.#db.prepare(`SELECT u.id, u.username, m.access, u.id = v.owner_id AS owner FROM members m JOIN users u ON u.id = m.user_id JOIN vaults v ON v.id = m.vault_id
      WHERE m.vault_id = ? ORDER BY owner DESC, u.username`).all(vaultId) as { id: string; username: string; access: Access; owner: number }[]).map((m) => ({ ...m, owner: m.owner === 1 }));
  }

  /** Shares a vault with a user, or changes what they may do in it. */
  share(ownerId: string, vaultId: string, username: string, access: Access) {
    this.ownedVault(ownerId, vaultId);
    const user = this.users().find((u) => u.username === cleanUsername(username) && !u.disabled);
    if (!user) throw new VaultError("NOT_FOUND", "There is no active user with that name. An administrator can add one in Settings.");
    if (user.id === ownerId) throw new VaultError("INVALID_INPUT", "You own this vault, so you can always edit it.");
    this.#db.prepare("INSERT INTO members (vault_id, user_id, access) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET access = excluded.access").run(vaultId, user.id, access);
  }

  /** Ends someone's access to a vault, and deletes their API tokens for it. The owner can do this to anyone else, and others only to themselves. */
  unshare(byUserId: string, vaultId: string, userId: string) {
    const vault = byUserId === userId ? this.vaultFor(byUserId, vaultId) : this.ownedVault(byUserId, vaultId);
    if (userId === vault.ownerId) throw new VaultError("INVALID_INPUT", "The owner always has access. Remove the vault instead.");
    this.#transaction(() => {
      this.#changedOne(this.#db.prepare("DELETE FROM members WHERE vault_id = ? AND user_id = ?").run(vaultId, userId), "member");
      this.#db.prepare("DELETE FROM tokens WHERE vault_id = ? AND user_id = ?").run(vaultId, userId);
    });
  }

  remote(vaultId: string): RemoteInfo | null {
    const row = this.#db.prepare("SELECT url, pushed, pushed_at AS pushedAt, error, failed_at AS failedAt FROM remotes WHERE vault_id = ?").get(vaultId) as { url: string; pushed: string | null; pushedAt: number | null; error: string | null; failedAt: number | null } | undefined;
    return row ? { ...row, pushedAt: date(row.pushedAt), failedAt: date(row.failedAt) } : null;
  }
  setRemote(vaultId: string, url: string) {
    this.#db.prepare("INSERT INTO remotes (vault_id, url) VALUES (?, ?) ON CONFLICT DO UPDATE SET url = excluded.url, pushed = NULL, pushed_at = NULL, error = NULL, failed_at = NULL").run(vaultId, url);
  }
  /** Records how sending went. Does nothing if the copy was turned off meanwhile. */
  remoteSent(vaultId: string, result: { pushed: string } | { error: string }, now = Date.now()) {
    if ("pushed" in result) this.#db.prepare("UPDATE remotes SET pushed = ?, pushed_at = ?, error = NULL, failed_at = NULL WHERE vault_id = ?").run(result.pushed, now, vaultId);
    else this.#db.prepare("UPDATE remotes SET error = ?, failed_at = ? WHERE vault_id = ?").run(result.error, now, vaultId);
  }
  dropRemote(vaultId: string) { this.#db.prepare("DELETE FROM remotes WHERE vault_id = ?").run(vaultId); }

  /** Something the server or a command wants to remember, such as when the last backup was made. */
  fact(name: string): string | null { return (this.#db.prepare("SELECT value FROM facts WHERE name = ?").get(name) as { value: string } | undefined)?.value ?? null; }
  setFact(name: string, value: string) { this.#db.prepare("INSERT INTO facts (name, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(name, value); }

  /** Refuses to give an app more than the person has. */
  checkChoice(userId: string, vaultId: string, access: Access, files: boolean) {
    if (lower(this.vaultFor(userId, vaultId).access, access) !== access)
      throw new VaultError("PERMISSION_DENIED", "You can only read this vault, so an app can only read it too.");
    if (files && access !== "edit") throw new VaultError("INVALID_INPUT", "An app that only reads cannot move or delete.");
  }

  /** Keeps a connection that a person agreed to on the sign-in page. It is listed, limited and revoked like an API token, but its secrets change all the time. */
  connect(userId: string, { vaultId, name, client, access, files, days }: { vaultId: string; name: string; client: string; access: Access; files: boolean; days: number | null }, now = Date.now()): { id: string; tokens: IssuedTokens } {
    this.checkChoice(userId, vaultId, access, files);
    const id = randomUUID();
    let tokens: IssuedTokens;
    this.#transaction(() => {
      // No token has this hash, because it is not a digest.
      this.#db.prepare("INSERT INTO tokens (id, hash, name, user_id, vault_id, access, files, expires, client) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, `connection:${id}`, cleanName(name), userId, vaultId, access, Number(files), days === null ? null : now + days * 86_400_000, client);
      tokens = this.#issue(id, now);
    });
    return { id, tokens: tokens! };
  }
  /** `parent` is the hash of the refresh token that was swapped for these. */
  #issue(connection: string, now: number, parent: string | null = null): IssuedTokens {
    const [access, refresh] = [`bmo_${randomBytes(32).toString("base64url")}`, `bmr_${randomBytes(32).toString("base64url")}`];
    this.#db.prepare("DELETE FROM issued WHERE connection_id = ? AND expires <= ?").run(connection, now);
    const add = this.#db.prepare("INSERT INTO issued (hash, connection_id, kind, expires, parent) VALUES (?, ?, ?, ?, ?)");
    add.run(digest(access), connection, "access", now + ACCESS_MS, parent);
    add.run(digest(refresh), connection, "refresh", now + REFRESH_MS, parent);
    return { access, refresh, seconds: ACCESS_MS / 1000 };
  }
  /**
   * Swaps a refresh token for new tokens. Each works once. One that comes back later was copied, and that ends the connection for everyone who has it.
   * One that comes back at once may only be a lost answer, so it gets new tokens too. But only one of those may be used to go on: a second one means that two sides are using the connection.
   */
  refresh(token: string, client: string, now = Date.now()): IssuedTokens | null {
    let tokens: IssuedTokens | null = null;
    this.#transaction(() => {
      const row = this.#db.prepare("SELECT i.hash, i.parent, i.connection_id AS id, i.used FROM issued i JOIN tokens t ON t.id = i.connection_id WHERE i.hash = ? AND i.kind = 'refresh' AND i.expires > ? AND t.client = ?")
        .get(digest(token), now, client) as { hash: string; parent: string | null; id: string; used: number | null } | undefined;
      if (!row) return;
      if (row.used !== null && now - row.used > REUSE_MS) return this.endConnection(row.id);
      const wentOn = this.#db.prepare("SELECT 1 FROM issued WHERE connection_id = ? AND kind = 'refresh' AND used IS NOT NULL AND hash <> ? AND parent IN (?, ?)").get(row.id, row.hash, row.hash, row.parent);
      if (wentOn) return this.endConnection(row.id);
      if (!this.currentGrant(row.id, now)) return; // expired, or the person lost access
      this.#db.prepare("UPDATE issued SET used = ? WHERE hash = ? AND used IS NULL").run(now, row.hash);
      tokens = this.#issue(row.id, now, row.hash);
    });
    return tokens;
  }
  endConnection(id: string) { this.#db.prepare("DELETE FROM tokens WHERE id = ? AND client IS NOT NULL").run(id); }

  /** The token is shown once; only its hash is stored. Without `days`, it works until it is revoked. */
  createToken(userId: string, vaultId: string, name: string, access: Access, days: number | null = null, { files = false, now = Date.now() }: { files?: boolean; now?: number } = {}): { token: string; info: TokenInfo } {
    this.checkChoice(userId, vaultId, access, files);
    const token = `bmk_${randomBytes(32).toString("base64url")}`;
    const info: TokenInfo = { id: randomUUID(), name: cleanName(name), vaultId, access, files, expires: date(days === null ? null : now + days * 86_400_000), lastUsed: null, client: null };
    this.#db.prepare("INSERT INTO tokens (id, hash, name, user_id, vault_id, access, files, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(info.id, digest(token), info.name, userId, vaultId, access, Number(files), info.expires && Date.parse(info.expires));
    return { token, info };
  }

  tokensFor(userId: string): TokenInfo[] {
    return (this.#db.prepare("SELECT id, name, vault_id AS vaultId, access, files, expires, last_used AS lastUsed, client FROM tokens WHERE user_id = ? ORDER BY name, id").all(userId) as unknown as (Omit<TokenInfo, "files" | "expires" | "lastUsed"> & { files: number; expires: number | null; lastUsed: number | null })[])
      .map((t) => ({ ...t, files: t.files === 1, expires: date(t.expires), lastUsed: date(t.lastUsed) }));
  }

  revokeToken(userId: string, tokenId: string) {
    this.#changedOne(this.#db.prepare("DELETE FROM tokens WHERE id = ? AND user_id = ?").run(tokenId, userId), "token");
  }

  /** Reads an Authorization header. A token never allows more than its user can do now. */
  findGrant(header: string | undefined, now = Date.now()): Grant | null {
    const token = header?.match(/^Bearer (bm[ko]_[\w-]{43})$/i)?.[1];
    const connection = token?.startsWith("bmo_") ? this.#db.prepare("SELECT connection_id AS id FROM issued WHERE hash = ? AND kind = 'access' AND expires > ?").get(digest(token), now) as { id: string } | undefined : undefined;
    const grant = connection ? this.#grant("id", connection.id, now) : token?.startsWith("bmk_") ? this.#grant("hash", digest(token), now) : null;
    if (grant) {
      // Reading must still work when this cannot be written, such as on a full disk.
      try { this.#db.prepare("UPDATE tokens SET last_used = ? WHERE id = ? AND (last_used IS NULL OR last_used < ?)").run(now, grant.tokenId, now - USED_MS); } catch { /* only a note */ }
    }
    return grant;
  }

  /** The same grant as it stands now, or null once the token is revoked, has expired or its user loses access. */
  currentGrant(tokenId: string, now = Date.now()): Grant | null { return this.#grant("id", tokenId, now); }

  #grant(column: "hash" | "id", value: string, now: number): Grant | null {
    const row = this.#db.prepare(`
      SELECT t.id AS tokenId, t.name AS tokenName, t.user_id AS userId, t.vault_id AS vaultId, t.access, t.files, m.access AS userAccess
      FROM tokens t JOIN users u ON u.id = t.user_id
      JOIN members m ON m.vault_id = t.vault_id AND m.user_id = t.user_id
      JOIN vaults v ON v.id = t.vault_id
      WHERE t.${column} = ? AND u.disabled = 0 AND v.removed IS NULL AND (t.expires IS NULL OR t.expires > ?)`).get(value, now) as (Omit<Grant, "files"> & { files: number; userAccess: Access }) | undefined;
    if (!row) return null;
    const { userAccess, ...grant } = row;
    const access = lower(grant.access, userAccess);
    return { ...grant, access, files: grant.files === 1 && access === "edit" };
  }

  #changedOne({ changes }: { changes: number | bigint }, what: string) {
    if (!changes) throw new VaultError("NOT_FOUND", `There is no such ${what}.`);
  }

  #transaction(work: () => void) {
    this.#db.exec("BEGIN IMMEDIATE");
    try { work(); this.#db.exec("COMMIT"); } catch (error) { this.#db.exec("ROLLBACK"); throw error; }
  }
}
