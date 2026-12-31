import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { NOTES, PASSWORD, editor, expect, save, show, test } from "./app.ts";

const STORY = "Projects/The Sacred Divide/Story Bible.md";
const at = (path: string) => path.split("/").map(encodeURIComponent).join("/");

test("first run: create the account, look at a folder, open a copy, sign out and in", async ({ app, page }) => {
  await page.goto(app.url);
  await expect(page.getByRole("heading", { name: "Set up Branchmark" })).toBeVisible();
  await page.getByLabel("Username").fill("andy");
  await page.getByLabel("Password", { exact: true }).fill("too short");
  await expect(page.getByText("3 more to go")).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Password again").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();

  await page.getByRole("button", { name: /Open notes I already have/ }).click();
  await page.getByRole("button", { name: "Sample notes" }).click();
  await page.getByRole("button", { name: "Choose “Sample notes”" }).click();
  await expect(page.getByText("7 notes in 10 folders. Nothing has been changed yet.")).toBeVisible();
  expect(existsSync(join(app.folder, ".git"))).toBe(false);
  await expect(page.getByLabel(/Work on a copy/)).toBeChecked();
  await page.getByRole("button", { name: "Copy and open" }).click();
  await expect(page.getByRole("heading", { name: "Sample notes" })).toBeVisible();
  await expect(page.getByRole("treeitem", { name: "Überblick – été" })).toBeVisible();
  expect(existsSync(join(app.folder, ".git"))).toBe(false);

  await page.getByRole("button", { name: "Vaults and settings" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.getByLabel("Username").fill("andy");
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("That username and password do not match.");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("tree")).toBeVisible();
});

test("browsing: drill down, tree, breadcrumbs, Back and keyboard, without changing anything", async ({ app, page, vault }) => { // T01, T18
  await page.goto(app.url);
  const main = page.getByRole("main");
  for (const name of ["one", "two", "three", "four", "five", "six"]) {
    await main.getByRole("link", { name, exact: true }).last().click();
    await expect(main.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await expect(main.locator(".children li")).toHaveCount(1);
  await main.getByRole("link", { name: "Deep" }).click();
  await expect(editor(page)).toHaveText("deep down");
  await expect(page.getByRole("treeitem", { name: "Deep" })).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(main.getByRole("heading", { name: "six" })).toBeVisible();
  await page.getByRole("navigation", { name: "Location" }).getByRole("link", { name: "two" }).click();
  await expect(main.getByRole("heading", { name: "two" })).toBeVisible();

  // The arrow opens a folder in the tree without leaving the page.
  const projects = page.getByRole("treeitem", { name: "Projects", exact: true }).first();
  await projects.getByRole("button", { name: "Open Projects" }).click();
  await expect(page.getByRole("treeitem", { name: "The Sacred Divide" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "two" })).toBeVisible();
  await projects.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("treeitem", { name: "The Sacred Divide" })).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("treeitem", { name: "The Sacred Divide" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main.getByRole("heading", { name: "The Sacred Divide" })).toBeVisible();
  await page.goto(`${app.url}/v/${vault.id}/Empty/`);
  await expect(page.getByText("Nothing in this folder yet")).toBeVisible();
  for (const [path, text] of Object.entries(NOTES)) expect(app.disk(path)).toBe(text);
  expect((await vault.api("GET", `/vaults/${vault.id}/history?path=Mixed.md`)).entries).toHaveLength(1);
});

test("reading: formatted, links work, and nothing in a note can run or load", async ({ app, page, vault }) => {
  const elsewhere: string[] = [];
  page.on("request", (r) => { if (!r.url().startsWith(app.url) && !r.url().startsWith("data:")) elsewhere.push(r.url()); });
  await page.goto(`${app.url}/v/${vault.id}/${at(STORY)}`);
  await show(page, "Read");
  const prose = page.getByRole("article");
  await expect(prose.getByRole("heading", { name: "Story Bible" })).toBeVisible();
  await expect(prose.locator(".properties")).toHaveText("statusdrafttagsworld, reference");
  await expect(prose.locator("strong")).toHaveText("Sacred Divide");
  await expect(prose.getByRole("checkbox").first()).toBeChecked();
  await expect(prose.locator("pre .tok-keyword")).toHaveText("const");
  await expect(prose.locator(".picture")).toHaveText("Picture on another site: map");
  await page.getByRole("button", { name: "Outline" }).click();
  await expect(page.getByRole("complementary", { name: "Outline" }).locator(".outline button")).toHaveText(["Story Bible", "Ground rules"]);
  await prose.getByRole("link", { name: "timeline" }).click();
  await expect(prose.getByRole("table")).toContainText("The river road opens");
  expect(page.url()).toMatch(/Timeline\.md#early-years$/);
  expect(await page.evaluate(() => "pwned" in window)).toBe(false);
  expect(elsewhere).toEqual([]);
});

test("editing changes one line, keeps mixed line endings, and saves on its own", async ({ app, page, vault }) => { // T02, T19
  await page.clock.install();
  await page.goto(`${app.url}/v/${vault.id}/Mixed.md`);
  await show(page, "Source");
  await expect(editor(page)).toContainText("third");
  expect(app.disk("Mixed.md")).toBe(NOTES["Mixed.md"]);
  await page.locator(".cm-line", { hasText: "second" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" line");
  await expect(page.getByRole("status").first()).toHaveText("Editing");
  await page.clock.runFor(50_000);
  await page.keyboard.press("Shift");
  expect(app.disk("Mixed.md")).toBe(NOTES["Mixed.md"]);
  await page.clock.runFor(11_000);
  await expect.poll(() => app.disk("Mixed.md")).toBe("first\r\nsecond line\nthird\r\nfourth\r\n");
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => app.disk("Mixed.md")).toBe("first\r\n**second line**\nthird\r\nfourth\r\n");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.getByRole("button", { name: "Task list" }).click();
  // Leaving the note saves it at once.
  await page.getByRole("treeitem", { name: "Projects", exact: true }).last().getByRole("button").first().click();
  await expect.poll(() => app.disk("Mixed.md"), { timeout: 2_500 }).toBe("first\r\n- [ ] second line\nthird\r\nfourth\r\n");
  // The commit follows the file by a moment.
  await expect.poll(async () => (await vault.api("GET", `/vaults/${vault.id}/history?path=Mixed.md`)).entries.map((e: { action: string }) => e.action)).toEqual(["edited", "edited", "edited", "created"]);
});

test("an AI edit appears in an open note, conflicts keep both texts, and History restores", async ({ app, page, vault }) => { // T07, T15
  const { token } = await vault.api("POST", "/tokens", { vaultId: vault.id, name: "Claude", access: "edit" });
  const ai = async (find_text: string, replacement: string) => {
    const call = async (name: string, args: object) => {
      const reply = await page.request.post(`${app.url}/mcp`, { headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
        data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
      const text = await reply.text();
      const { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: {"))!.slice(6));
      expect(result.isError ?? false, JSON.stringify(result)).toBe(false);
      return JSON.parse(result.content[0].text);
    };
    const { revision } = await call("read_note", { path: STORY });
    await call("edit_note", { path: STORY, expected_revision: revision, operation: "find_replace", find_text, replacement });
  };
  await page.goto(`${app.url}/v/${vault.id}/${at(STORY)}`);
  await show(page, "Read");
  await expect(page.getByRole("article")).toContainText("is a ridge");
  await ai("is a ridge", "is a long ridge");
  await expect(page.getByRole("article")).toContainText("is a long ridge");

  await show(page, "Live");
  await page.locator(".cm-line", { hasText: "Draw the map" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" soon");
  await ai("Name the river", "Name the big river");
  await expect(page.getByRole("heading", { name: "This note changed while you were typing" })).toBeVisible();
  await expect(editor(page)).toContainText("Draw the map soon");
  expect(app.disk(STORY)).toContain("Name the big river");
  expect(app.disk(STORY)).not.toContain("soon");
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(() => app.disk(STORY)).toContain("Draw the map soon");
  expect(app.disk(STORY)).toContain("- [x] Name the river\n");

  await page.getByRole("button", { name: "History", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "History" });
  await expect(panel.locator(".commits button")).toHaveCount(3);
  await panel.locator(".commits button", { hasText: "Claude" }).click();
  await expect(panel.locator(".diff .add").last()).toContainText("Name the big river");
  await panel.getByRole("button", { name: "Look at this version" }).click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect.poll(() => app.disk(STORY)).toContain("Name the big river");
  expect(app.disk(STORY)).not.toContain("soon");
  await expect(editor(page)).toContainText("Name the big river");
  await expect(panel.locator(".commits button").first()).toContainText("Restored an older version");
});

test("text survives a lost connection and a closed page", async ({ app, page, vault, context }) => {
  await page.goto(`${app.url}/v/${vault.id}/Projects.md`);
  await editor(page).click();
  await context.setOffline(true);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Written offline.");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("status").first()).toContainText("cannot be reached");
  await page.close({ runBeforeUnload: false });
  await context.setOffline(false);
  const again = await context.newPage();
  await again.goto(`${app.url}/v/${vault.id}/Projects.md`);
  await expect(again.locator(".cm-content")).toContainText("Written offline.");
  await expect.poll(() => app.disk("Projects.md")).toMatch(/^Written offline\.\n?$/);
});

test("files: create, rename with link updates, duplicate, move, trash and undo", async ({ app, page, vault }) => {
  await page.goto(`${app.url}/v/${vault.id}/Projects/${at("The Sacred Divide")}/`);
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "New document" }).click();
  await page.getByLabel("Name").fill("Places: north & south?");
  await page.getByRole("button", { name: "Create" }).click();
  await editor(page).click();
  await page.keyboard.type("# Places");
  await save(page);
  const base = "Projects/The Sacred Divide";
  await expect.poll(() => app.disk(`${base}/Places: north & south?.md`)).toBe("# Places");

  const actions = async (name: string, action: string) => {
    await page.getByRole("treeitem", { name, exact: true }).last().hover();
    await page.getByRole("button", { name: `Actions for ${name}` }).last().click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await actions("Timeline", "Rename");
  await page.getByLabel("New name").fill("Dates");
  await expect(page.getByLabel("Update links in 1 note")).toBeChecked();
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.getByRole("treeitem", { name: "Dates" })).toBeVisible();
  await expect.poll(() => app.disk(`${base}/Story Bible.md`)).toContain("[timeline](Dates.md#early-years)");
  await actions("Dates", "Duplicate");
  await expect(page).toHaveURL(/Dates%20copy\.md$/);
  await expect(editor(page)).toContainText("The river road opens");
  expect(app.disk(`${base}/Dates copy.md`)).toBe(NOTES[`${base}/Timeline.md`]);

  // Moving the folder around an open note with new text keeps both together.
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("new line");
  await actions("The Sacred Divide", "Move");
  await page.getByRole("button", { name: "Top of the vault" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Empty" }).click();
  await page.getByRole("button", { name: "Move to “Empty”" }).click();
  await expect(page).toHaveURL(/\/Empty\/The%20Sacred%20Divide\/Dates%20copy\.md$/);
  expect(app.disk("Empty/The Sacred Divide/Dates copy.md")).toContain("new line");
  await expect(editor(page)).toContainText("new line");

  await actions("The Sacred Divide", "Move to trash");
  await expect(page.getByText("5 notes will go with it.")).toBeVisible();
  await page.getByRole("button", { name: "Move to trash" }).click();
  await expect(page.getByText("Nothing in this folder yet")).toBeVisible();
  expect(existsSync(join(app.folder, "Empty/The Sacred Divide"))).toBe(false);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(main.getByRole("link", { name: "The Sacred Divide" })).toBeVisible();
  expect(readdirSync(join(app.folder, "Empty/The Sacred Divide"))).toHaveLength(5);
  await actions("Mixed", "Move to trash");
  await page.getByRole("button", { name: "Move to trash" }).click();
  await page.getByRole("button", { name: "Vaults and settings" }).click();
  await page.getByRole("menuitem", { name: "Trash" }).click();
  await page.getByRole("button", { name: "Restore" }).click();
  await expect.poll(() => existsSync(join(app.folder, "Mixed.md"))).toBe(true);
  expect(app.disk("Mixed.md")).toBe(NOTES["Mixed.md"]);
});

test("search finds text, highlights it and opens the note with its folders", async ({ app, page, vault }) => {
  await page.goto(app.url);
  await expect(page.getByRole("tree")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("crossing");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.locator("mark")).toHaveText("crossing");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toContainText("Knows every crossing");
  await expect(page.getByRole("treeitem", { name: "Protagonist" })).toBeVisible();
  expect(vault.id).toBeTruthy();
});

test("changes by other programs show up, and deletions wait for a decision", async ({ app, page, vault }) => { // T08
  await page.goto(`${app.url}/v/${vault.id}/Projects.md`);
  await expect(editor(page)).toContainText("named like a folder");
  app.write("Projects.md", "Changed in another app.\n");
  app.write("Fresh.md", "new\n");
  await expect(editor(page)).toContainText("Changed in another app", { timeout: 12_000 });
  await expect(page.getByRole("treeitem", { name: "Fresh" })).toBeVisible();
  rmSync(join(app.folder, "Überblick – été.md"));
  await expect(page.getByText("1 change made outside Branchmark needs your decision.")).toBeVisible({ timeout: 12_000 });
  await page.getByRole("link", { name: "Review" }).click();
  await page.getByRole("button", { name: "Put back" }).click();
  await expect(page.getByText("Nothing is waiting")).toBeVisible();
  expect(app.disk("Überblick – été.md")).toBe(NOTES["Überblick – été.md"]);
  // A note removed elsewhere while open says so.
  await page.goto(`${app.url}/v/${vault.id}/${at("one/two/three/four/five/six/Deep.md")}`);
  await expect(editor(page)).toHaveText("deep down");
  renameSync(join(app.folder, "one/two/three/four/five/six/Deep.md"), join(app.folder, "gone.txt"));
  await expect(page.getByText("This note was moved or deleted elsewhere")).toBeVisible({ timeout: 12_000 });
});

test("settings: make and revoke an API token", async ({ app, page, vault }) => {
  await page.goto(`${app.url}/settings/${vault.id}`);
  await page.getByRole("link", { name: "AI access" }).click();
  await page.getByRole("button", { name: "New API token" }).click();
  await page.getByLabel(/Which app/).fill("Claude Code");
  await page.getByRole("button", { name: "Create token" }).click();
  const token = await page.locator(".secret").textContent();
  const list = () => page.request.post(`${app.url}/mcp`, { headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" }, data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect(await (await list()).text()).not.toContain('"name":"edit_note"');
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(/Not used yet\. Expires on/)).toBeVisible();
  await page.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByText("Revoked.")).toBeVisible();
  expect((await list()).status()).toBe(401);
});

test("the file list: long names keep their endings, and its width can be changed", async ({ app, page, vault }) => {
  for (const n of [1, 2]) await vault.api("POST", `/vaults/${vault.id}/notes`, { path: `The Sacred Divide first book outline V${n}.md`, content: "x\n" });
  await page.goto(`${app.url}/v/${vault.id}/`);
  const side = page.locator(".side");
  const edge = page.getByRole("separator", { name: "Width of the file list" });
  const width = async () => Math.round((await side.boundingBox())!.width);
  const usual = await width();
  const row = page.getByRole("treeitem", { name: "The Sacred Divide first book outline V2" });
  const [start, end] = [row.locator(".short > span").first(), row.locator(".short > span").last()];
  const cut = (part: typeof start) => part.evaluate((e) => e.scrollWidth > e.clientWidth);
  await expect(end).toHaveText("tline V2");
  expect([await cut(start), await cut(end)]).toEqual([true, false]);
  const inside = async () => { const [e, r] = [(await end.boundingBox())!, (await row.boundingBox())!]; return e.x + e.width <= r.x + r.width; };
  expect(await inside()).toBe(true);

  const box = (await edge.boundingBox())!;
  const drag = async (by: number) => { const b = (await edge.boundingBox())!; await page.mouse.move(b.x + 4, box.y + 300); await page.mouse.down(); await page.mouse.move(b.x + 4 + by, box.y + 320, { steps: 5 }); await page.mouse.up(); };
  await drag(150);
  expect(await width()).toBe(usual + 150);
  expect(await cut(start)).toBe(false);
  await page.mouse.move(900, 400); // let go: moving on changes nothing
  expect(await width()).toBe(usual + 150);
  await page.reload();
  await expect(edge).toHaveAttribute("aria-valuenow", String(usual + 150));

  await drag(-600);
  expect(await width()).toBe(180);
  expect(await inside()).toBe(true);
  await edge.press("ArrowRight");
  expect(await width()).toBe(196);
  await edge.press("End");
  expect(await width()).toBe(640);
  await page.setViewportSize({ width: 1000, height: 800 });
  expect(await width()).toBe(500);
  await expect(edge).toHaveAttribute("aria-valuenow", "500");
  await page.setViewportSize({ width: 1360, height: 860 });
  await edge.dblclick();
  expect(await width()).toBe(usual);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the file tree is a drawer and nothing is wider than the screen", async ({ app, page, vault }) => {
    await page.goto(`${app.url}/v/${vault.id}/Projects/`);
    await page.getByRole("button", { name: "Files" }).click();
    await page.getByRole("treeitem", { name: "Mixed" }).getByRole("button", { name: "Mixed", exact: true }).click();
    await expect(editor(page)).toContainText("second");
    await expect(page.getByRole("tree")).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    await page.evaluate(() => localStorage.setItem("branchmark:panel", "history"));
    await page.reload();
    await expect(editor(page)).toBeVisible();
    await expect(page.getByRole("complementary", { name: "History" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
