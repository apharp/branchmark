// Release tests on the production image: compose, HTTPS through a proxy, restart, backup and restore, and a full disk. Run: npm run test:image
// Needs Docker. Uses its own project name, ports and temporary folders.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import { chromium } from "@playwright/test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const PASSWORD = "correct horse battery";
const LONG = Array.from({ length: 700 }, (_, i) => `Line ${i} with seven more words in it.`).join("\r\n");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const passed = (what: string) => console.log(`✓ ${what}`);

/** A signed-in browser's view of the API. */
function site(url: string) {
  let cookie = "";
  const call = async (method: string, path: string, body?: object) => {
    const reply = await fetch(`${url}/api${path}`, { method, headers: { origin: url, cookie, ...(body && { "content-type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
    const set = reply.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    const text = await reply.text();
    return { status: reply.status, set, data: text ? JSON.parse(text) : null };
  };
  return { call, cookie: () => cookie, ok: async (method: string, path: string, body?: object) => { const r = await call(method, path, body); assert(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`); return r.data; } };
}
async function mcp(url: string, token: string) {
  const client = new Client({ name: "release-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return { client, use: async (name: string, args: object) => JSON.parse(((await client.callTool({ name, arguments: args as Record<string, unknown> })).content as { text: string }[])[0]!.text) };
}

/** Before the backup: set up over HTTPS and use everything that must come back. */
async function use(url: string, code: string) {
  const browser = site(url);
  assert.equal((await browser.call("POST", "/setup", { username: "andy", password: PASSWORD, code: "wrong" })).status, 403);
  const made = await browser.call("POST", "/setup", { username: "andy", password: PASSWORD, code });
  assert.match(made.set!, /^__Host-branchmark=.*HttpOnly; SameSite=Lax.*Secure$/);
  passed("T10: HTTPS setup needs the code from the log, and signs in with a secure cookie");
  const { id } = await browser.ok("POST", "/vaults", { name: "Notes" });
  const vault = `/vaults/${id}`;
  await browser.ok("POST", `${vault}/notes`, { path: "One/Two/Three/Four/Five/Six/Long.md", content: LONG });
  const { token } = await browser.ok("POST", "/tokens", { vaultId: id, name: "Tester", access: "edit" });
  const events = await fetch(`${url}/api${vault}/events`, { headers: { cookie: browser.cookie() } });
  const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value!, /connected/);

  const { client, use } = await mcp(url, token);
  assert.equal((await client.listTools()).tools.length, 11);
  const [hit] = (await use("search_notes", { query: "\"Line 345\"" })).results;
  const { revision } = await use("read_note", { path: hit.path, start_line: 340, end_line: 350 });
  const edit = await use("edit_note", { path: hit.path, expected_revision: revision, operation: "find_replace", find_text: "Line 345 ", replacement: "Changed 345 " });
  assert.match(edit.commit_id, /^[0-9a-f]{40}$/);
  const seen = await Promise.race([reader.read(), sleep(5000).then(() => null)]);
  assert.match(seen?.value ?? "", /event: change/);
  await reader.cancel();
  await client.close();
  assert.equal((await browser.ok("GET", `${vault}/notes?path=${encodeURIComponent(hit.path)}`)).content, LONG.replace("Line 345 ", "Changed 345 "));
  passed("T05, T12: an MCP client edits one line over HTTPS, and an open browser hears of it at once");
  const { revision: gone } = await browser.ok("POST", `${vault}/notes`, { path: "Deleted.md", content: "bring me back" });
  await browser.ok("POST", `${vault}/trash`, { path: "Deleted.md", kind: "note", expected: gone });

  const chrome = await chromium.launch();
  try {
    const page = await (await chrome.newContext({ ignoreHTTPSErrors: true })).newPage();
    await page.goto(url);
    await page.getByLabel("Username").fill("andy");
    await page.getByLabel("Password").fill(PASSWORD);
    await page.keyboard.press("Enter");
    await page.getByText("One", { exact: true }).first().waitFor();
    passed("the web app signs in and works over HTTPS");
  } finally { await chrome.close(); }

  const statuses: number[] = [];
  for (let i = 0; i < 12; i++) statuses.push((await site(url).call("POST", "/session", { username: "andy", password: "x" })).status);
  assert.equal(statuses.at(-1), 429);
  return { id, token };
}

/** The copy to a Git server: makes the key, or turns the copy on and waits until everything has arrived. */
async function remote(url: string, id: string, address?: string) {
  const browser = site(url);
  await browser.ok("POST", "/session", { username: "andy", password: PASSWORD });
  const path = `/vaults/${id}/remote`;
  if (!address) return (await browser.ok("POST", `${path}/key`)).publicKey as string;
  await browser.ok("POST", path, { url: address });
  let status = await browser.ok("GET", path);
  for (let i = 0; i < 80 && !status.current; i++) { await sleep(250); status = await browser.ok("GET", path); }
  assert(status.current && !status.error && status.hostKeys.length, JSON.stringify(status));
  await browser.ok("DELETE", path);
  return status.pushed as string;
}

/** After a restart or a restore: everything is still there. */
async function check(url: string, { id, token }: { id: string; token: string }, restored: boolean) {
  const browser = site(url);
  await browser.ok("POST", "/session", { username: "andy", password: PASSWORD });
  const vault = `/vaults/${id}`;
  const path = "One/Two/Three/Four/Five/Six/Long.md";
  const note = await browser.ok("GET", `${vault}/notes?path=${encodeURIComponent(path)}`);
  assert.equal(note.content, LONG.replace("Line 345 ", "Changed 345 "));
  const { client, use } = await mcp(url, token);
  assert.equal((await use("search_notes", { query: "\"Changed 345\"" })).results[0].path, path);
  await client.close();
  if (!restored) return;
  const { entries } = await browser.ok("GET", `${vault}/history?path=${encodeURIComponent(path)}`);
  assert.deepEqual(entries.map((e: { action: string; source: string }) => [e.action, e.source]), [["edited", "mcp"], ["created", "web"]]);
  await browser.ok("POST", `${vault}/history/restore`, { path, expected: note.revision, version: { commit: entries[1].commit, path } });
  assert.equal((await browser.ok("GET", `${vault}/notes?path=${encodeURIComponent(path)}`)).content, LONG);
  await browser.ok("POST", `${vault}/search/rebuild`);
  const [item] = (await browser.ok("GET", `${vault}/trash`)).items;
  await browser.ok("POST", `${vault}/trash/restore`, { id: item.id });
  assert.equal((await browser.ok("GET", `${vault}/notes?path=Deleted.md`)).content, "bring me back");
}

const handshake = (port: number) => new Promise<void>((resolve, reject) => {
  const socket = connect({ host: "127.0.0.1", port, servername: "notes.localhost", rejectUnauthorized: false, timeout: 5_000 }, () => { socket.destroy(); resolve(); });
  socket.on("error", reject).on("timeout", () => socket.destroy(new Error("The proxy does not answer.")));
});

async function compose() {
  const top = mkdtempSync(join(tmpdir(), "branchmark-release-"));
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const url = `https://notes.localhost:${port}`;
  const net = `10.213.${port % 250}`;
  const project = `branchmark-release-${port}`;
  const settings = (name: string) => {
    for (const folder of ["vault", "state", "notes"]) mkdirSync(join(top, name, folder), { recursive: true });
    mkdirSync(join(top, "backup"), { recursive: true });
    writeFileSync(join(top, `${name}.env`), Object.entries({ BASE_URL: url, VAULT_DIR: join(top, name, "vault"), STATE_DIR: join(top, name, "state"), NOTES_DIR: join(top, name, "notes"), BACKUP_DIR: join(top, "backup"),
      APP_UID: process.getuid!(), APP_GID: process.getgid!(), APP_PORT: port + 1, HTTPS_PORT: port, PROXY_ADDRESS: `${net}.10`, TRUSTED_PROXIES: `${net}.10`, SUBNET: `${net}.0/24` }).map(([k, v]) => `${k}=${v}\n`).join(""));
  };
  const docker = (name: string, ...args: string[]) => execFileSync("docker", ["compose", "-p", project, "--env-file", join(top, `${name}.env`), "-f", "compose.yaml", "-f", "tests/release/compose.https.yaml", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  /** Runs one of the steps above in a process that trusts the proxy's certificate. */
  const step = (...args: string[]) => {
    const { status, stdout } = spawnSync(process.execPath, [import.meta.filename, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, NODE_EXTRA_CA_CERTS: join(top, "ca.crt") } });
    const lines = stdout.trim().split("\n");
    for (const line of lines.filter((l) => l.startsWith("✓"))) console.log(line);
    assert.equal(status, 0, `the step ${args[0]} failed`);
    return lines.at(-1)!;
  };
  const up = async (name: string) => {
    docker(name, "up", "-d", "--build", "--wait");
    for (let i = 0; ; i++) {
      try { writeFileSync(join(top, "ca.crt"), docker(name, "exec", "proxy", "cat", "/data/caddy/pki/authorities/local/root.crt")); break; } catch (error) { if (i === 40) throw error; await sleep(250); }
    }
    // The proxy makes the site's own certificate a moment after that one, and refuses connections until then.
    for (let i = 0; ; i++) {
      try { await handshake(port); return; } catch (error) { if (i === 40) throw error; await sleep(250); }
    }
  };
  const admin = "src/server/admin.ts";
  settings("first"); settings("second");
  try {
    await up("first");
    const code = /Setup code: (\w+)/.exec(docker("first", "logs", "branchmark"))?.[1];
    assert(code, "no setup code in the log");
    const used = step("use", url, code);
    const kept = JSON.parse(used) as { id: string };
    // That visitor is blocked for a minute now. Someone at another address must not be.
    const ask = `require("https").request({ host: "${net}.10", servername: "notes.localhost", rejectUnauthorized: false, path: "/api/session", method: "POST", headers: { host: "notes.localhost:${port}", origin: "${url}", "content-type": "application/json" } }, (r) => { console.log(r.statusCode); r.resume(); }).end('{"username":"andy","password":"x"}')`;
    assert.equal(docker("first", "exec", "-T", "branchmark", "node", "-e", ask).trim(), "401");
    passed("T10: sign-in limits apply to each visitor behind the proxy, not to everyone");

    docker("first", "restart", "branchmark");
    docker("first", "up", "-d", "--wait");
    step("check", url, used);
    passed("T11: a restart keeps notes, accounts, API tokens and search");
    const onHost = (command: string) => docker("first", "exec", "-T", "git-host", "sh", "-c", command).trim();
    const key = JSON.parse(step("remote", url, kept.id)) as string;
    assert.match(key, /^ssh-ed25519 [\w+/=]+ branchmark$/);
    onHost(`echo '${key}' >> /home/git/.ssh/authorized_keys`);
    const sent = JSON.parse(step("remote", url, kept.id, "git@git-host:notes.git")) as string;
    assert.equal(onHost("git --git-dir=/home/git/notes.git -c safe.directory=* log --all -1 --format=%H"), sent);
    passed("a vault's history is copied to a real Git server over SSH, with its own key");
    process.stdout.write(docker("first", "exec", "-T", "branchmark", "node", admin, "backup", "/backup", "3"));
    docker("first", "down");
    const [name] = readdirSync(join(top, "backup"));
    process.stdout.write(docker("second", "run", "--rm", "-T", "--no-deps", "branchmark", "node", admin, "restore", `/backup/${name}`));
    await up("second");
    step("check", url, used, "restored");
    passed("T11: a backup restored into a clean installation has the notes, history, trash, accounts and API tokens");
    const log = docker("second", "logs", "branchmark").split("\n").filter((l) => /\dZ /.test(l));
    assert.deepEqual(log, []);
  } finally {
    docker("second", "down", "--volumes", "--rmi", "local"); // this run's own containers, network and image tag
    rmSync(top, { recursive: true, force: true });
  }
}

const HARDENED = ["--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"];
/** Starts the image alone, and stops it afterwards. */
async function alone(options: string[], work: (url: string, name: string) => Promise<void>) {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const [url, name] = [`http://localhost:${port}`, `branchmark-release-${port}`];
  execFileSync("docker", ["run", "-d", "--init", "--name", name, ...HARDENED, "-p", `127.0.0.1:${port}:8080`, "-e", `BASE_URL=${url}`, ...options, IMAGE], { stdio: "ignore" });
  try {
    for (let i = 0; i < 100 && !(await fetch(`${url}/readyz`).then((r) => r.ok, () => false)); i++) await sleep(100);
    await work(url, name);
  } finally { execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" }); }
}

/** T09: the disk fills up while notes are being saved. */
async function fullDisk() {
  await alone(["--tmpfs", "/vault:size=12m,uid=1000", "--tmpfs", "/state:size=64m,uid=1000"], async (url) => {
    const browser = site(url);
    await browser.ok("POST", "/setup", { username: "andy", password: PASSWORD });
    const vault = `/vaults/${(await browser.ok("POST", "/vaults", { name: "Notes" })).id}`;
    const saved = new Map<string, string>();
    const random = () => Array.from({ length: 12 }, () => crypto.getRandomValues(Buffer.alloc(60_000)).toString("base64")).join("\n");
    let failed = 0;
    for (let i = 0; i < 40 && failed < 3; i++) {
      const [path, content] = [i % 2 ? "Again.md" : `Note ${i}.md`, random()];
      const old = saved.has(path) ? await browser.ok("GET", `${vault}/notes?path=${path}`) : null;
      const reply = old ? await browser.call("PATCH", `${vault}/notes`, { path, expected: old.revision, changes: [[old.content.length, ...content.split("\n")]] }) : await browser.call("POST", `${vault}/notes`, { path, content });
      if (reply.status < 300) saved.set(path, content);
      else { failed++; assert(reply.status >= 500 && reply.data.error.code, JSON.stringify(reply)); }
    }
    assert.equal(failed, 3, "the disk never filled up");
    for (const [path, content] of saved) assert.equal((await browser.ok("GET", `${vault}/notes?path=${encodeURIComponent(path)}`)).content, content);
    const { notes } = await browser.ok("GET", `${vault}/tree`);
    assert.deepEqual([...notes].sort(), [...saved.keys()].sort());
    passed(`T09: with a full disk, ${failed} saves were refused and all ${saved.size} saved notes stayed whole`);
  });
}

/** T13 on a small server: two processor cores and 1 GB of memory. */
async function speed() {
  const top = mkdtempSync(join(tmpdir(), "branchmark-release-"));
  for (const folder of ["vault", "state", "home"]) mkdirSync(join(top, folder));
  try {
    await alone(["--cpus", "2", "--memory", "1g", "--user", `${process.getuid!()}:${process.getgid!()}`, "-v", `${top}/vault:/vault`, "-v", `${top}/state:/state`, "-v", `${top}/home:/data/home`, "-e", "OPEN_FROM=/data/home"], async (url, name) => {
      execFileSync(process.execPath, ["tests/release/speed.ts"], { stdio: "inherit", env: { ...process.env, URL_UNDER_TEST: url, FILL: join(top, "home") } });
      console.log(execFileSync("docker", ["stats", "--no-stream", "--format", "memory {{.MemUsage}}, processor {{.CPUPerc}}", name], { encoding: "utf8" }).trim());
    });
  } finally { rmSync(top, { recursive: true, force: true }); }
}

/** Runs a command, showing its output only at the end, so that several can run at once. */
const command = (what: string, args: string[], env: Record<string, string> = {}) => new Promise<void>((resolve, reject) => {
  const child = spawn(args[0]!, args.slice(1), { env: { ...process.env, ...env } });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (c) => { output += c; });
  child.on("close", (code) => { console.log(`${code ? "✗" : "✓"} ${what}\n${output.split("\n").slice(code ? -80 : -8).join("\n")}`); code ? reject(new Error(`${what} failed`)) : resolve(); });
});

const IMAGE = process.env.IMAGE ?? "branchmark:release";
const TESTS = "branchmark:release-tests";
const PARTS: Record<string, () => Promise<void>> = {
  compose, disk: fullDisk, speed,
  browser: () => command("the browser tests against the image", ["npx", "playwright", "test", "--trace", "off", "--workers", "4"], { IMAGE }),
  suite: () => command("the test suite inside the image, as an ordinary user", ["docker", "run", "--rm", "--init", TESTS]),
  root: () => command("the test suite inside the image, as root", ["docker", "run", "--rm", "--init", "--user", "0", TESTS]),
};
const [part, ...args] = process.argv.slice(2);
if (part === "use") console.log(JSON.stringify(await use(args[0]!, args[1]!)));
else if (part === "remote") console.log(JSON.stringify(await remote(args[0]!, args[1]!, args[2])));
else if (part === "check") await check(args[0]!, JSON.parse(args[1]!), args[2] === "restored");
else if (part) await PARTS[part]!();
else {
  await command("the image builds", ["docker", "build", "-t", IMAGE, "."]);
  await command("the test image builds", ["docker", "build", "-t", TESTS, "--build-arg", `IMAGE=${IMAGE}`, "-f", "tests/release/Dockerfile", "."]);
  const results = await Promise.allSettled(["compose", "disk", "suite", "root"].map((name) => PARTS[name]!()));
  // Afterwards: on Linux, Chrome drops what it is loading when another test adds or removes a Docker network (ERR_NETWORK_CHANGED).
  results.push(...await Promise.allSettled([PARTS.browser!()]));
  for (const r of results) if (r.status === "rejected") { console.error(r.reason); process.exitCode = 1; }
  await speed(); // alone, so nothing else slows it down
}
