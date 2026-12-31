import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Accounts } from "../../src/server/auth/accounts.ts";
import { readConfig } from "../../src/server/config.ts";
import { PASSWORD } from "../helpers/vault.ts";

describe("settings", () => {
  const good = { VAULT_ROOT: "/vault", STATE_ROOT: "/state", BASE_URL: "https://notes.example.com" };
  it("accepts safe settings and refuses the rest", () => {
    expect(readConfig(good)).toMatchObject({ origin: "https://notes.example.com", hosts: ["notes.example.com"], host: "127.0.0.1", port: 8080, trustedProxies: [], openFrom: [], local: false });
    expect(readConfig({ ...good, BASE_URL: "http://localhost:3000", ALLOWED_HOSTS: "a, b" })).toMatchObject({ origin: "http://localhost:3000", hosts: ["localhost", "a", "b"], local: true });
    expect(readConfig(good).oidc).toBeNull();
    expect(readConfig({ ...good, OIDC_ISSUER: "https://id.example.com", OIDC_CLIENT_ID: "abc", OIDC_NAME: "Pocket ID" }).oidc).toMatchObject({ clientId: "abc", clientSecret: null, name: "Pocket ID" });
    for (const bad of [{ BASE_URL: "" }, { BASE_URL: "http://notes.example.com" }, { BASE_URL: "https://notes.example.com/app" }, { BASE_URL: "notes" }, { VAULT_ROOT: undefined },
      { STATE_ROOT: "/vault/state" }, { VAULT_ROOT: "/state" }, { STATE_ROOT: "/" }, { PORT: "x" }, { OIDC_ISSUER: "https://id.example.com" }, { OIDC_CLIENT_ID: "x" }, { OIDC_ISSUER: "http://id.example.com", OIDC_CLIENT_ID: "x" }]) expect(() => readConfig({ ...good, ...bad })).toThrow();
  });
});

describe("the server process", () => {
  it("adds users from the command line, serves, refuses a second copy and stops cleanly", async () => {
    const base = mkdtempSync(join(tmpdir(), "branchmark-"));
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const url = `http://localhost:${port}`;
    const env = { ...process.env, VAULT_ROOT: join(base, "vaults"), STATE_ROOT: join(base, "state"), BASE_URL: url, PORT: String(port), HOST: "127.0.0.1" };
    const admin = (args: string[], input = "") => spawnSync(process.execPath, ["src/server/admin.ts", ...args], { env, input, encoding: "utf8" });
    const start = () => {
      const child = spawn(process.execPath, ["src/server/main.ts"], { env });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (c) => { output += c; });
      return { child, output: () => output, exit: new Promise<number | null>((resolve) => child.on("exit", resolve)) };
    };

    const server = start();
    await expect.poll(server.output, { timeout: 20_000 }).toContain("There are no users yet");
    const second = start();
    expect(await second.exit).toBe(1);
    expect(second.output()).toContain("Another Branchmark server is already using this state folder.");

    expect(admin(["add-user", "andy"], "short\n")).toMatchObject({ status: 1, stderr: "Use a password of 12 to 1024 characters.\n" });
    expect(admin(["add-user", "andy"], `${PASSWORD}\n`)).toMatchObject({ status: 0, stdout: "Added andy.\n" });
    expect(admin(["users"]).stdout).toBe("andy\n");
    expect(admin(["nonsense"]).status).toBe(1);
    const signIn = async (password = PASSWORD) => fetch(`${url}/api/session`, { method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ username: "andy", password }) });
    const reply = await signIn();
    expect(reply.status).toBe(200);
    const cookie = reply.headers.get("set-cookie")!.split(";")[0]!;
    const events = async () => { // an open stream must not keep the server from stopping
      const made = await fetch(`${url}/api/vaults`, { method: "POST", headers: { origin: url, cookie, "content-type": "application/json" }, body: '{"name":"Notes"}' });
      return fetch(`${url}/api/vaults/${(await made.json()).id}/events`, { headers: { cookie } });
    };
    expect((await events()).status).toBe(200);
    expect(admin(["set-password", "ANDY"], "another long password\n").status).toBe(0);
    expect((await fetch(`${url}/api/session`, { headers: { cookie } })).status).toBe(401);
    expect((await signIn("another long password")).status).toBe(200);
    expect(admin(["disable", "andy"]).status).toBe(0);
    expect((await signIn("another long password")).status).toBe(401);

    server.child.kill("SIGTERM");
    expect(await server.exit).toBe(0);
    for (const secret of [PASSWORD, cookie.split("=")[1]!]) {
      expect(server.output()).not.toContain(secret);
      expect(readFileSync(join(base, "state", "app.sqlite"), "latin1")).not.toContain(secret);
    }
  });

  it("upgrades an account database from the previous version", async () => {
    const state = mkdtempSync(join(tmpdir(), "branchmark-"));
    const accounts = new Accounts(state);
    const user = await accounts.createUser("andy", PASSWORD);
    accounts.close();
    const db = new DatabaseSync(join(state, "app.sqlite"));
    db.exec(`DROP TABLE identities; DROP TABLE remotes; DROP TABLE facts; ALTER TABLE users DROP COLUMN saving; ALTER TABLE vaults DROP COLUMN removed; ALTER TABLE vaults DROP COLUMN outside; ALTER TABLE vaults DROP COLUMN layout; ALTER TABLE tokens DROP COLUMN files; DROP TABLE issued; ALTER TABLE tokens DROP COLUMN client;
      ALTER TABLE tokens DROP COLUMN expires; ALTER TABLE tokens DROP COLUMN last_used; DROP TABLE sessions; ALTER TABLE users DROP COLUMN admin; PRAGMA user_version = 1`);
    db.close();
    const again = new Accounts(state);
    expect((await again.signIn("andy", PASSWORD))?.user).toEqual(user);
    again.close();
  });
});
