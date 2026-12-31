import { test as base, expect, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PASSWORD } from "../helpers/vault.ts";

export const NOTES: Record<string, string> = {
  "Projects/The Sacred Divide/Story Bible.md": "---\nstatus: draft\ntags: [world, reference]\n---\n\n# Story Bible\n\nThe **Sacred Divide** is a ridge. Dates live in the [timeline](Timeline.md#early-years).\n\n## Ground rules\n\n- [x] Name the river\n- [ ] Draw the map\n\n```js\nconst old = \"gate\";\n```\n\n<script>window.pwned = 1</script>\n\n![map](https://example.com/map.png)\n",
  "Projects/The Sacred Divide/Timeline.md": "# Timeline\n\n## Early years\n\n| Year | Event |\n| --- | --- |\n| 1 | The river road opens |\n",
  "Projects/The Sacred Divide/Characters/Protagonist.md": "# Protagonist\n\nKnows every crossing.\n",
  "one/two/three/four/five/six/Deep.md": "deep down\n",
  "Mixed.md": "first\r\nsecond\nthird\r\nfourth\r\n",
  "Überblick – été.md": "# Ünïcode\n",
  "Projects.md": "A note named like a folder.\n",
};

export interface App { url: string; folder: string; disk: (path: string) => string; write: (path: string, text: string | Uint8Array) => void }

const freePort = () => new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });

export interface Vault { id: string; api: (method: string, path: string, body?: object) => Promise<any> }

export const test = base.extend<{ app: App; vault: Vault; serverEnv: Record<string, string> }>({
  /** More settings for the server. */
  serverEnv: [{}, { option: true }],
  /** No page may have an unexpected error. */
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
    await use(page);
    expect(errors).toEqual([]);
  },
  /** A new server with sample notes in a folder that is not a vault yet. */
  app: async ({ serverEnv }, use) => {
    const top = mkdtempSync(join(tmpdir(), "branchmark-"));
    const folder = join(top, "home", "Sample notes");
    const write = (path: string, text: string | Uint8Array) => { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text); };
    for (const [path, text] of Object.entries(NOTES)) write(path, text);
    mkdirSync(join(folder, "Empty"));
    const port = await freePort();
    const url = `http://localhost:${port}`;
    // With IMAGE set, the same tests run against a built container image instead of the source.
    const image = process.env.IMAGE;
    if (image) for (const own of ["vaults", "state"]) mkdirSync(join(top, own));
    // Chrome on Linux drops what it is loading when a network interface comes or goes, as with every container that has its own (ERR_NETWORK_CHANGED).
    const network = process.platform === "linux" ? ["--network", "host", "-e", "HOST=127.0.0.1", "-e", `PORT=${port}`] : ["-p", `127.0.0.1:${port}:8080`];
    const server = image ? spawn("docker", ["run", "--rm", "--init", "--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", `${process.getuid!()}:${process.getgid!()}`,
      ...network, "-v", `${top}/vaults:/vault`, "-v", `${top}/state:/state`, "-v", `${top}/home:/data/home`, "-e", "OPEN_FROM=/data/home", "-e", `BASE_URL=${url}`, ...Object.entries(serverEnv).flatMap(([k, v]) => ["-e", `${k}=${v}`]), image])
      : spawn(process.execPath, ["src/server/main.ts"], { env: { ...process.env, ...serverEnv, VAULT_ROOT: join(top, "vaults"), STATE_ROOT: join(top, "state"), OPEN_FROM: join(top, "home"), BASE_URL: url, PORT: String(port), HOST: "127.0.0.1" } });
    let output = "";
    for (const stream of [server.stdout, server.stderr]) stream.on("data", (c) => { output += c; });
    await expect.poll(() => output, { timeout: 20_000 }).toContain("is running");
    await use({ url, folder, write, disk: (path) => readFileSync(join(folder, path), "utf8") });
    const stopped = new Promise((resolve) => server.on("exit", resolve));
    server.kill("SIGTERM");
    await stopped;
    expect(output.split("\n").filter((l) => /^\d{4}-.*Z /.test(l))).toEqual([]); // nothing unexpected was logged
  },
  /** Signed in, with the sample folder opened in place. */
  vault: async ({ app, page }, use) => {
    const api = async (method: string, path: string, body?: object) => {
      const reply = await page.request.fetch(`${app.url}/api${path}`, { method, headers: { origin: app.url }, ...(body && { data: body }) });
      if (!reply.ok()) throw new Error(`${method} ${path}: ${reply.status()} ${await reply.text()}`);
      return reply.status() === 204 ? null : reply.json();
    };
    await api("POST", "/setup", { username: "andy", password: PASSWORD });
    const { id } = await api("POST", "/places/open", { path: "Sample notes", name: "Sample", copy: false });
    await use({ id, api });
  },
});

/** The editor's text box. */
export const editor = (page: Page) => page.locator(".cm-content");
/** Saves at once, from anywhere on the page. */
export const save = (page: Page) => page.keyboard.press("ControlOrMeta+s");
/** Changes how an open note is shown. */
export const show = (page: Page, view: "Live" | "Source" | "Read") => page.getByRole("group", { name: "View" }).getByRole("button", { name: view, exact: true }).click();
export { expect, PASSWORD };
