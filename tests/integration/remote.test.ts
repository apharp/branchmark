import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseRemote } from "../../src/server/vault/remote.ts";
import { PASSWORD, makeServer, signIn } from "../helpers/vault.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

/** Stands in for ssh and the other server: notes how it was called, then runs the Git command here. */
async function setUp({ open = false } = {}) {
  const there = mkdtempSync(join(tmpdir(), "branchmark remote-")); // a space, so quoting is tested
  const ssh = join(there, "fake ssh");
  writeFileSync(ssh, `#!/bin/sh\necho "$@" >> '${there}/calls'\n[ -f '${there}/down' ] && { cat '${there}/down' >&2; exit 255; }\nfor last; do :; done\ncd '${there}' && exec sh -c "$last"\n`);
  chmodSync(ssh, 0o755);
  const repo = (name: string) => { mkdirSync(join(there, name)); git(join(there, name), "init", "-q", "--bare", "-b", "main"); return join(there, name); };
  const asked: string[] = [];
  const server = await makeServer(undefined, null, { remote: { ssh, fetch: (async (url: string) => { asked.push(url); return new Response("", { status: open ? 200 : 404, headers: { "content-type": "application/x-git-upload-pack-advertisement" } }); }) as typeof fetch } });
  await server.accounts.createUser("andy", PASSWORD);
  const { call } = await signIn(server, "andy");
  const id = (await call("POST", "/vaults", { name: "Notes" })).body.id as string;
  const at = `/vaults/${id}`;
  const save = (path: string, content = "x\n") => call("POST", `${at}/notes`, { path, content });
  const here = join(server.root, "notes");
  return { ...server, call, id, at, save, repo, there, asked, here, calls: () => readFileSync(join(there, "calls"), "utf8") };
}

describe("addresses of repositories", () => {
  it("are accepted only in forms that cannot carry options, commands or secrets", () => {
    expect(parseRemote(" git@github.com:you/notes.git ")).toEqual({ url: "git@github.com:you/notes.git", host: "github.com", path: "you/notes.git" });
    expect(parseRemote("https://github.com/you/notes").url).toBe("git@github.com:you/notes.git");
    expect(parseRemote("https://github.com/you/notes.git").url).toBe("git@github.com:you/notes.git");
    expect(parseRemote("ssh://git@git.example.com:2222/you/notes.git")).toMatchObject({ host: "git.example.com", path: "you/notes.git" });
    for (const bad of ["", "/etc", "file:///etc", "ext::sh -c id", "git@-oProxyCommand=id:x", "-oProxyCommand=id@h:x", "git@h:-x", "ssh://-oProxyCommand=id/x", "git@h:a;id", "git@h:a b", "git@h:$(id)", "git@h:a'b", "http://h/x", "https://user:secret@github.com/a/b", "https://h:8443/a/b"])
      expect(() => parseRemote(bad), bad).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  });
});

describe("the copy in a Git repository", () => {
  it("holds the whole history, follows new saves, and explains failures", async () => {
    const s = await setUp();
    const far = s.repo("notes.git");
    await s.save("a.md");
    expect((await s.call("GET", `${s.at}/remote`)).body).toMatchObject({ on: false, publicKey: null });
    expect((await s.call("POST", `${s.at}/remote`, { url: "git@example.com:notes.git" })).status).toBe(422); // no key yet
    const { publicKey } = (await s.call("POST", `${s.at}/remote/key`)).body;
    expect(publicKey).toMatch(/^ssh-ed25519 \S+ branchmark$/);
    expect((await s.call("POST", `${s.at}/remote/key`)).body.publicKey).toBe(publicKey);
    const key = join(s.state, "vaults", s.id, "remote", "key");
    expect(statSync(key).mode & 0o777).toBe(0o600);

    expect((await s.call("POST", `${s.at}/remote`, { url: "git@example.com:notes.git" })).status).toBe(200);
    expect((await s.call("POST", `${s.at}/remote/push`)).body).toMatchObject({ on: true, current: true, error: null, url: "git@example.com:notes.git" });
    expect(git(far, "rev-parse", "main")).toBe(git(s.here, "rev-parse", "HEAD"));
    expect(s.calls()).toContain("StrictHostKeyChecking=accept-new");
    expect(s.asked).toEqual(["https://example.com/notes.git/info/refs?service=git-upload-pack"]);

    // Later saves arrive on their own.
    const reports: unknown[] = [];
    const stop = s.vaults.watchRemotes((_, error) => reports.push(error), 50);
    await s.save("b.md");
    await expect.poll(() => git(far, "rev-parse", "main")).toBe(git(s.here, "rev-parse", "HEAD"));

    // Saving does not depend on the other server.
    writeFileSync(join(s.there, "down"), "ssh: connect to host example.com port 22: Connection refused\n");
    expect((await s.save("c.md")).status).toBe(201);
    await expect.poll(async () => (await s.call("GET", `${s.at}/remote`)).body.error).toBe("The other server cannot be reached.");
    expect((await s.call("GET", "/status")).body.vaults[0].remote).toMatchObject({ current: false, error: "The other server cannot be reached." });
    await new Promise((r) => setTimeout(r, 300));
    expect(reports).toHaveLength(1); // it waits longer before trying again
    rmSync(join(s.there, "down"));
    expect((await s.call("POST", `${s.at}/remote/push`)).body).toMatchObject({ current: true, error: null });

    // Someone else's commit there is never overwritten.
    const clone = join(s.there, "clone");
    git(s.there, "clone", "-q", far, clone);
    git(clone, "commit", "-q", "--allow-empty", "-m", "theirs");
    git(clone, "push", "-q");
    const theirs = git(far, "rev-parse", "main");
    await s.save("d.md");
    const refused = await s.call("POST", `${s.at}/remote/push`);
    expect(refused).toMatchObject({ status: 422, body: { error: { message: expect.stringContaining("never overwrites") } } });
    expect(git(far, "rev-parse", "main")).toBe(theirs);
    stop();

    expect((await s.call("DELETE", `${s.at}/remote`)).status).toBe(204);
    expect(existsSync(key)).toBe(false);
    expect((await s.call("GET", `${s.at}/remote`)).body).toMatchObject({ on: false, publicKey: null });
    expect(git(s.here, "status", "--porcelain")).toBe("");
    expect(s.errors).toHaveLength(1); // the refusal, for the log
    await s.close();
  });

  it("starts only with an empty repository, or one that already has this vault", async () => {
    const s = await setUp();
    await s.save("a.md");
    await s.call("POST", `${s.at}/remote/key`);
    const other = s.repo("other.git");
    const clone = join(s.there, "clone");
    git(s.there, "clone", "-q", other, clone);
    git(clone, "commit", "-q", "--allow-empty", "-m", "README");
    git(clone, "push", "-q", "origin", "HEAD:main");
    const refused = await s.call("POST", `${s.at}/remote`, { url: "git@example.com:other.git" });
    expect(refused).toMatchObject({ status: 422, body: { error: { message: expect.stringContaining("already has something else") } } });
    expect((await s.call("GET", `${s.at}/remote`)).body.on).toBe(false);
    expect((await s.call("POST", `${s.at}/remote`, { url: "git@example.com:missing.git" })).body.error.message).toContain("no such repository");

    const far = s.repo("notes.git");
    git(s.here, "push", "-q", far, "HEAD:refs/heads/main");
    await s.save("b.md");
    expect((await s.call("POST", `${s.at}/remote`, { url: "git@example.com:notes.git" })).status).toBe(200);
    await s.call("POST", `${s.at}/remote/push`);
    expect(git(far, "rev-parse", "main")).toBe(git(s.here, "rev-parse", "HEAD"));
    await s.close();
  });

  it("refuses a repository that anyone can read, before contacting it with the key", async () => {
    const s = await setUp({ open: true });
    s.repo("notes.git");
    await s.call("POST", `${s.at}/remote/key`);
    expect(await s.call("POST", `${s.at}/remote`, { url: "https://example.com/notes" })).toMatchObject({ status: 422, body: { error: { message: expect.stringContaining("Make it private") } } });
    expect(existsSync(join(s.there, "calls"))).toBe(false);
    await s.close();
  });
});
