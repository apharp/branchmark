// Measures speed with 10,000 notes in a deep tree and a 100 KB note. Run: npm run speed
// Set URL_UNDER_TEST and FILL (a folder that server may open) to measure a server that is already running.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium } from "@playwright/test";

const WORDS = "river stone lantern harbor winter ledger copper meadow signal bridge orchard ember canyon thread voyage mirror anchor cedar quartz falcon".split(" ");
const PASSWORD = "correct horse battery";
const base = process.env.FILL ? null : mkdtempSync(join(tmpdir(), "branchmark-speed-"));
const home = process.env.FILL ?? join(base!, "home");
const folder = join(home, "Speed");
/** Six levels deep: 10 x 10 x 1 x 1 x 10 folders with 10 notes in each. */
const paths = Array.from({ length: 10_000 }, (_, i) => `Area ${Math.floor(i / 1000)}/Topic ${Math.floor(i / 100) % 10}/deep/deeper/Part ${Math.floor(i / 10) % 10}/Note ${i}.md`);
const text = (i: number) => `# Note ${i}\n\n${Array.from({ length: 80 }, (_, n) => WORDS[(i * 7 + n * n * 3 + n) % WORDS.length]).join(" ")}\n\n## Details\n\nUnique${i}word here. See [[Note ${(i * 37) % 10_000}]].\n`;
const large = "# Large\n\n" + "Plain line with *some* **marks**, a [link](Other.md) and more words to read.\n\n".repeat(1300);
for (const [i, path] of paths.entries()) { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text(i)); }
writeFileSync(join(folder, "Large.md"), large);

const port = 20_000 + Math.floor(Math.random() * 20_000);
const url = process.env.URL_UNDER_TEST ?? `http://localhost:${port}`;
const server = base ? spawn(process.execPath, ["src/server/main.ts"], { stdio: "inherit", env: { ...process.env, VAULT_ROOT: join(base, "vaults"), STATE_ROOT: join(base, "state"), OPEN_FROM: home, BASE_URL: url, PORT: String(port), HOST: "127.0.0.1" } }) : null;
for (let i = 0; i < 100 && !(await fetch(`${url}/readyz`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));

let cookie = "";
async function call(method: string, path: string, body?: object) {
  const reply = await fetch(`${url}/api${path}`, { method, headers: { origin: url, cookie, ...(body && { "content-type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
  if (!reply.ok) throw new Error(`${method} ${path}: ${reply.status} ${await reply.text()}`);
  cookie = reply.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return reply.status === 204 ? null : reply.json() as Promise<any>;
}
const results: Record<string, string> = {};
async function measure(name: string, times: number, work: (i: number) => Promise<unknown>) {
  const took: number[] = [];
  for (let i = 0; i < times; i++) { const from = performance.now(); await work(i); took.push(performance.now() - from); }
  took.sort((a, b) => a - b);
  results[name] = times === 1 ? `${Math.round(took[0]!)} ms` : `${took[times >> 1]!.toFixed(0)} ms, slowest ${took.at(-1)!.toFixed(0)}`;
}

try {
  await call("POST", "/setup", { username: "speed", password: PASSWORD });
  let id = "";
  await measure("open the folder as a copy", 1, async () => { ({ id } = await call("POST", "/places/open", { path: "Speed", name: "Speed", copy: true })); });
  const vault = `/vaults/${id}`;
  await measure("first search, which builds the index", 1, () => call("GET", `${vault}/search?q=Unique77word`));
  await measure("search for one word", 40, async (i) => { if ((await call("GET", `${vault}/search?q=Unique${i * 211}word`)).results.length !== 1) throw new Error("not found"); });
  await measure("search for common words", 20, (i) => call("GET", `${vault}/search?q=${WORDS[i]}+${WORDS[(i + 5) % 20]}`));
  await measure("list a folder", 40, (i) => call("GET", `${vault}/tree?path=${encodeURIComponent(dirname(paths[i * 100]!))}`));
  await measure("read the 100 KB note", 20, () => call("GET", `${vault}/notes?path=Large.md`));
  const save = async (path: string, note: { revision: string; content: string }) => {
    const { revision } = await call("PATCH", `${vault}/notes`, { path, expected: note.revision, changes: [[0, "x"], ...(note.content.length ? [note.content.length] : [])] });
    note.revision = revision; note.content = `x${note.content}`;
  };
  for (const [name, path] of [["a small note", paths[1234]!], ["the 100 KB note", "Large.md"]] as const) {
    const note = await call("GET", `${vault}/notes?path=${encodeURIComponent(path)}`);
    await measure(`save ${name}`, 25, () => save(path, note));
  }
  await measure("search right after a save", 1, () => call("GET", `${vault}/search?q=lantern`));
  await measure("history of a note", 10, () => call("GET", `${vault}/history?path=Large.md`));
  await measure("first look at links, which reads every note", 1, () => call("GET", `${vault}/links/broken`));
  await measure("the notes that link to a note", 10, (i) => call("GET", `${vault}/links/back?path=${encodeURIComponent(paths[i * 10]!)}`));
  await measure("the same right after a save", 5, async (i) => { await call("POST", `${vault}/notes`, { path: `New ${i}.md`, content: "x" }); await call("GET", `${vault}/links/back?path=Large.md`); });
  await measure("recent changes", 10, () => call("GET", `${vault}/recent`));
  await measure("rename a note that others link to", 3, async (i) => { const path = paths[i * 10 + 5]!; const { revision } = await call("GET", `${vault}/notes?path=${encodeURIComponent(path)}`);
    const { links } = await call("POST", `${vault}/move`, { path, kind: "note", to: `Renamed ${i}.md`, expected: revision }); if (links.updated.length !== 1 || links.left.length) throw new Error("links were not updated"); });
  await measure("move a folder of 1,000 notes, whose links stay right", 1, async () => call("POST", `${vault}/move`, { path: "Area 9", kind: "folder", to: "Moved", expected: (await call("GET", `${vault}/folders/inspect?path=Area%209`)).revision }));
  const chrome = await chromium.launch();
  try {
    const page = await (await chrome.newContext()).newPage();
    const [name, value] = cookie.split("=") as [string, string];
    await page.context().addCookies([{ name, value, url }]);
    await measure("browser: open the vault", 1, async () => { await page.goto(`${url}/v/${id}`); await page.getByRole("treeitem", { name: "Area 3" }).waitFor(); });
    await measure("browser: open a folder in the tree", 5, (i) => page.getByRole("treeitem", { name: `Area ${i}`, exact: true }).getByRole("button").first().click().then(() => page.getByRole("treeitem", { name: "Topic 0", exact: true }).nth(i).waitFor()));
    await measure("browser: open the 100 KB note", 1, async () => { await page.goto(`${url}/v/${id}/Large.md`); await page.locator(".cm-line", { hasText: "Plain line" }).first().waitFor(); });
    await page.locator(".cm-line", { hasText: "Plain line" }).nth(4).click();
    await measure("browser: type a letter in it and draw it", 60, async () => { await page.keyboard.press("a"); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r)))); });
    if (!(await page.locator(".cm-line", { hasText: "a".repeat(60) }).count())) throw new Error("the letters are missing");
  } finally { await chrome.close(); }
  if (server) {
    await new Promise((r) => setTimeout(r, 2_000));
    const to = join(base!, "backups");
    mkdirSync(to);
    await measure("back up", 1, async () => { execFileSync(process.execPath, ["src/server/admin.ts", "backup", to], { env: { ...process.env, VAULT_ROOT: join(base!, "vaults"), STATE_ROOT: join(base!, "state") } }); });
    const cpu = () => execFileSync("ps", ["-o", "time=", "-p", String(server.pid)]).toString().trim().split(":").reduce((all, n) => all * 60 + Number(n), 0);
    const before = cpu();
    await new Promise((r) => setTimeout(r, 15_000));
    results["processor use while idle, without Git"] = `${((cpu() - before) / 15 * 100).toFixed(1)}% of one core`;
    results["memory"] = `${Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", String(server.pid)])) / 1024)} MB`;
  }
  console.log(`${cpus()[0]?.model}, ${process.platform}`);
  console.table(results);
} finally {
  if (server) { const stopped = new Promise((r) => server.on("exit", r)); server.kill("SIGTERM"); await stopped; }
  if (base) rmSync(base, { recursive: true, force: true }); // made above
}
