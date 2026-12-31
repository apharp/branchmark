import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VaultError } from "../errors.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";

export type Access = "read" | "edit";
export interface User { id: string; username: string; disabled: boolean; /** May open existing folders on the server as vaults. The first user is one. */ admin: boolean }
export interface VaultInfo { id: string; name: string; folder: string; ownerId: string; access: Access }
export interface TokenInfo { id: string; name: string; vaultId: string; access: Access }
/** What one API token allows right now. */
export interface Grant { tokenId: string; tokenName: string; userId: string; vaultId: string; access: Access }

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
`];
/** How long a browser stays signed in. */
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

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
    const name = username.normalize("NFKC").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(name))
      throw new VaultError("INVALID_INPUT", "Use a username of 1 to 32 letters, numbers, dots, dashes or underscores.");
    const id = randomUUID();
    const hash = await hashPassword(password);
    const row = this.#db.prepare(`
      INSERT INTO users (id, username, password, admin) SELECT ?, ?, ?, NOT EXISTS (SELECT 1 FROM users)
      WHERE ? = 0 OR NOT EXISTS (SELECT 1 FROM users) ON CONFLICT (username) DO NOTHING RETURNING admin`).get(id, name, hash, first ? 1 : 0) as { admin: number } | undefined;
    if (!row) throw new VaultError("ALREADY_EXISTS", first ? "Branchmark is already set up. Sign in instead." : "That username is taken.");
    return { id, username: name, disabled: false, admin: row.admin === 1 };
  }

  users(): User[] {
    return (this.#db.prepare("SELECT id, username, disabled, admin FROM users ORDER BY username").all() as { id: string; username: string; disabled: number; admin: number }[])
      .map((u) => ({ id: u.id, username: u.username, disabled: u.disabled === 1, admin: u.admin === 1 }));
  }

  /** Also signs the user out everywhere. API tokens keep working. */
  async setPassword(userId: string, password: string) {
    const hash = await hashPassword(password);
    this.#transaction(() => {
      this.#changedOne(this.#db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hash, userId), "user");
      this.#db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    });
  }

  /** A disabled user is signed out and cannot sign in, and their API tokens stop working until they are enabled again. */
  setDisabled(userId: string, disabled: boolean) {
    this.#transaction(() => {
      this.#changedOne(this.#db.prepare("UPDATE users SET disabled = ? WHERE id = ?").run(disabled ? 1 : 0, userId), "user");
      if (disabled) this.#db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    });
  }

  /** Checks a password and signs in. Returns the secret for the browser's cookie; only its hash is stored. */
  async signIn(username: string, password: string, now = Date.now()): Promise<{ user: User; session: string } | null> {
    const user = await this.checkPassword(username, password);
    if (!user) return null;
    const session = randomBytes(32).toString("base64url");
    this.#db.prepare("DELETE FROM sessions WHERE expires <= ?").run(now);
    this.#db.prepare("INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)").run(digest(session), user.id, now + SESSION_MS);
    return { user, session };
  }

  signOut(session: string) { this.#db.prepare("DELETE FROM sessions WHERE hash = ?").run(digest(session)); }

  sessionUser(session: string, now = Date.now()): User | null {
    const row = this.#db.prepare(`
      SELECT u.id, u.username, u.admin FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.hash = ? AND s.expires > ? AND u.disabled = 0`).get(digest(session), now) as { id: string; username: string; admin: number } | undefined;
    return row ? { id: row.id, username: row.username, disabled: false, admin: row.admin === 1 } : null;
  }

  /** Null for an unknown user, a wrong password or a disabled user, without saying which. */
  async checkPassword(username: string, password: string): Promise<User | null> {
    const find = () => this.#db.prepare("SELECT id, username, password, disabled, admin FROM users WHERE username = ?")
      .get(username.normalize("NFKC").trim().toLowerCase()) as { id: string; username: string; password: string; disabled: number; admin: number } | undefined;
    const row = find();
    const matches = await verifyPassword(password, row?.password ?? await this.#decoy);
    const now = find(); // the account may have changed while hashing
    if (!row || !matches || !now || now.disabled || now.password !== row.password) return null;
    return { id: row.id, username: row.username, disabled: false, admin: now.admin === 1 };
  }

  addVault(id: string, name: string, folder: string, ownerId: string) {
    this.#transaction(() => {
      this.#db.prepare("INSERT INTO vaults (id, name, folder, owner_id) VALUES (?, ?, ?, ?)").run(id, name, folder, ownerId);
      this.#db.prepare("INSERT INTO members (vault_id, user_id, access) VALUES (?, ?, 'edit')").run(id, ownerId);
    });
  }

  /** For server upkeep only. Requests use vaultsFor(). */
  allVaults(): { id: string; name: string; folder: string }[] {
    return this.#db.prepare("SELECT id, name, folder FROM vaults ORDER BY id").all() as { id: string; name: string; folder: string }[];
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
    return this.#db.prepare(`
      SELECT v.id, v.name, v.folder, v.owner_id AS ownerId, m.access FROM members m
      JOIN vaults v ON v.id = m.vault_id JOIN users u ON u.id = m.user_id
      WHERE m.user_id = ? AND u.disabled = 0 ORDER BY v.name, v.id`).all(userId) as unknown as VaultInfo[];
  }

  vaultFor(userId: string, vaultId: string): VaultInfo {
    const vault = this.vaultsFor(userId).find((v) => v.id === vaultId);
    if (!vault) throw new VaultError("NOT_FOUND", "There is no such vault.");
    return vault;
  }

  /** The token is shown once; only its hash is stored. */
  createToken(userId: string, vaultId: string, name: string, access: Access): { token: string; info: TokenInfo } {
    if (lower(this.vaultFor(userId, vaultId).access, access) !== access)
      throw new VaultError("PERMISSION_DENIED", "You can only read this vault, so its tokens can only read.");
    const token = `bmk_${randomBytes(32).toString("base64url")}`;
    const info: TokenInfo = { id: randomUUID(), name: cleanName(name), vaultId, access };
    this.#db.prepare("INSERT INTO tokens (id, hash, name, user_id, vault_id, access) VALUES (?, ?, ?, ?, ?, ?)")
      .run(info.id, digest(token), info.name, userId, vaultId, access);
    return { token, info };
  }

  tokensFor(userId: string): TokenInfo[] {
    return this.#db.prepare("SELECT id, name, vault_id AS vaultId, access FROM tokens WHERE user_id = ? ORDER BY name, id").all(userId) as unknown as TokenInfo[];
  }

  revokeToken(userId: string, tokenId: string) {
    this.#changedOne(this.#db.prepare("DELETE FROM tokens WHERE id = ? AND user_id = ?").run(tokenId, userId), "token");
  }

  /** Reads an Authorization header. A token never allows more than its user can do now. */
  findGrant(header: string | undefined): Grant | null {
    const token = header?.match(/^Bearer (bmk_[\w-]{43})$/i)?.[1];
    return token ? this.#grant("hash", digest(token)) : null;
  }

  /** The same grant as it stands now, or null once the token is revoked or its user loses access. */
  currentGrant(tokenId: string): Grant | null { return this.#grant("id", tokenId); }

  #grant(column: "hash" | "id", value: string): Grant | null {
    const row = this.#db.prepare(`
      SELECT t.id AS tokenId, t.name AS tokenName, t.user_id AS userId, t.vault_id AS vaultId, t.access, m.access AS userAccess
      FROM tokens t JOIN users u ON u.id = t.user_id
      JOIN members m ON m.vault_id = t.vault_id AND m.user_id = t.user_id
      WHERE t.${column} = ? AND u.disabled = 0`).get(value) as (Grant & { userAccess: Access }) | undefined;
    if (!row) return null;
    const { userAccess, ...grant } = row;
    return { ...grant, access: lower(grant.access, userAccess) };
  }

  #changedOne({ changes }: { changes: number | bigint }, what: string) {
    if (!changes) throw new VaultError("NOT_FOUND", `There is no such ${what}.`);
  }

  #transaction(work: () => void) {
    this.#db.exec("BEGIN IMMEDIATE");
    try { work(); this.#db.exec("COMMIT"); } catch (error) { this.#db.exec("ROLLBACK"); throw error; }
  }
}
