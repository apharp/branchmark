import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { NOTES, editor, expect, show, test, type App, type Vault, save } from "./app.ts";

const png = () => Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGNgYPiPB41KY0MAWbVjndlE7zQAAAAASUVORK5CYII=", "base64");
const LONG = ["---", "title: Long", "custom: {a: [1, 2]}", "---", "", "# Long note", "", "<!-- a comment -->", "", "- one", "    - two spaces  ", "\t- a tab", "  * star", "1) paren", "", "%%custom%% ==mark== [[Wiki Link|shown]] ^block-id", "", "> [!note]- Callout", "> text", "",
  "| a | b |", "|---|:-:|", "| 1 \\| 2 | **x** |", "", "```mermaid", "flowchart LR", "  A --> B", "```", "", "~~~", "tilde", "~~~", "", "Setext", "======", "", "[ref]: https://example.com \"T\"", "", "End of the first part", ""].join("\r\n")
  + "Plain line with *some* **marks** and a [link](Other.md).\r\n\r\n".repeat(1200) + "No newline at the end";

/** Opens a note made for one test. */
async function open(app: App, page: Page, vault: Vault, text: string, name = "Test.md") {
  await vault.api("POST", `/vaults/${vault.id}/notes`, { path: name, content: text });
  await page.goto(`${app.url}/v/${vault.id}/${name}`);
  await expect(editor(page)).toBeVisible();
}
const line = (page: Page, text: string | RegExp) => page.locator(".cm-line", { hasText: text });
/** The marks of one line that can be seen. */
const seen = (l: Locator) => l.evaluate((e) => (e as HTMLElement).innerText);
/** Pastes or drops a file into the editor, as a person would. */
const give = (page: Page, type: "paste" | "drop", files: { name: string; type: string; data: string }[], plain = "") => editor(page).evaluate((target, { type, files, plain }) => {
  const data = new DataTransfer();
  for (const f of files) data.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
  if (plain) data.setData("text/plain", plain);
  const { left, top } = target.getBoundingClientRect();
  target.dispatchEvent(type === "paste" ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: left + 60, clientY: top + 30 }));
}, { type, files, plain });

test("T02: looking at a long note in every view changes nothing, and one edit changes one line", async ({ app, page, vault }) => {
  await open(app, page, vault, LONG, "Long.md");
  const wheel = async () => { await page.mouse.move(800, 500); for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 2500); await page.waitForTimeout(60); } };
  await wheel();
  await show(page, "Source"); await wheel();
  await show(page, "Read"); await wheel();
  await show(page, "Live");
  await page.keyboard.press("ControlOrMeta+Home");
  await page.locator(".cm-line", { hasText: "End of the first part" }).click();
  await page.keyboard.press("ControlOrMeta+s");
  await page.waitForTimeout(1500);
  expect(app.disk("Long.md") === LONG).toBe(true);
  expect((await vault.api("GET", `/vaults/${vault.id}/history?path=Long.md`)).entries).toHaveLength(1);
  await page.keyboard.press("End");
  await page.keyboard.type(" changed");
  const changed = LONG.replace("End of the first part", "End of the first part changed");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => app.disk("Long.md") === changed).toBe(true);
});

test("T03: typing Markdown shows it finished, and the cursor brings the marks back", async ({ app, page, vault }) => {
  await open(app, page, vault, "");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("# Title\nSome **bold** and *slanted* text.\n\n- [ ] first");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second");
  const text = "# Title\nSome **bold** and *slanted* text.\n\n- [ ] first\n- [ ] second";
  await save(page);
  await expect.poll(() => app.disk("Test.md")).toBe(text);
  await expect(page.locator(".lp-h1")).toHaveText("Title");
  expect(await seen(line(page, "bold"))).toBe("Some bold and slanted text.");
  await expect(page.locator(".lp-strong")).toHaveCSS("font-weight", /^[67]00$/);
  await expect(page.getByRole("checkbox")).toHaveCount(2);

  // The marks show where the cursor is, and only there.
  await page.locator(".lp-strong").click();
  await expect.poll(() => seen(line(page, "bold"))).toBe("Some **bold** and slanted text.");
  await page.locator(".lp-h1").click();
  await expect.poll(() => seen(page.locator(".lp-h1"))).toBe("# Title");
  expect(await seen(line(page, "bold"))).toBe("Some bold and slanted text.");
  await page.getByRole("searchbox").or(page.getByRole("button", { name: /Search/ })).first().focus();
  await expect.poll(() => seen(page.locator(".lp-h1"))).toBe("Title");

  // Copying gives the exact Markdown, and undo goes back to it.
  await page.locator(".lp-h1").click();
  await page.keyboard.press("ControlOrMeta+a");
  const copied = await editor(page).evaluate((target) => { const data = new DataTransfer(); target.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true })); return data.getData("text/plain"); });
  expect(copied).toBe(text);
  await page.keyboard.press("Delete");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => app.disk("Test.md")).toBe(text);

  await page.locator(".lp-h1").click();
  // A task is ticked with the mouse or the keyboard.
  await page.getByRole("checkbox").first().click();
  await save(page);
  await expect.poll(() => app.disk("Test.md")).toBe(text.replace("[ ] first", "[x] first"));
  await line(page, "second").click();
  await page.keyboard.press("End");
  await page.keyboard.press("ControlOrMeta+Enter");
  await save(page);
  await expect.poll(() => app.disk("Test.md")).toBe(text.replaceAll("[ ]", "[x]"));
});

test("tables, diagrams and properties open for editing with the mouse and the arrow keys", async ({ app, page, vault }) => {
  const text = "---\nstatus: draft\n---\n\nabove\n\n| a | b |\n| --- | --- |\n| one | two |\n\nbetween\n\n```mermaid\nflowchart LR\n  A[Start] --> B\n```\n\nbelow\n";
  await open(app, page, vault, text);
  await expect(page.locator(".cm-content .properties")).toHaveText("statusdraft");
  await expect(page.locator(".cm-content table")).toBeVisible();
  await expect(page.locator(".cm-content .diagram img")).toBeVisible({ timeout: 20_000 });
  // The first click lands where the pointer is. Nothing opens under it and moves the text away.
  await line(page, "between").click();
  await page.keyboard.type("+");
  await save(page);
  await expect.poll(() => app.disk("Test.md")).toMatch(/\n\n(?=.*\+)[betwn+]+\n\n```/);
  expect(app.disk("Test.md").replace("+", "")).toBe(text);
  await page.keyboard.press("Backspace");
  await page.getByRole("cell", { name: "two" }).click();
  await page.keyboard.type("!");
  await save(page);
  await expect.poll(() => app.disk("Test.md")).toBe(text.replace("two", "two!"));
  await line(page, "above").click();
  await expect(page.getByRole("cell", { name: "two!" })).toBeVisible();
  for (const [from, key, inside] of [["above", "ArrowDown", "| a | b |"], ["between", "ArrowUp", "| one | two! |"], ["between", "ArrowDown", "```mermaid"], ["below", "ArrowUp", "```"]] as const) {
    await line(page, from).click();
    await page.keyboard.press(key); await page.keyboard.press(key);
    await expect(line(page, inside).first(), `${key} from ${from}`).toBeVisible();
  }
  // While its text is open, the drawing stays below it.
  await line(page, "A[Start]").click();
  await expect(page.locator(".cm-content .diagram img")).toBeVisible();
  await line(page, "above").click();
  await page.locator(".cm-content .properties").click();
  await expect(line(page, "status: draft")).toBeVisible();
});

test("links are followed with a click, and edited by moving into them", async ({ app, page, vault }) => {
  await open(app, page, vault, "# Top\n\nGo [there](Projects.md) or [down](#far-down) or [bad](javascript:alert(1)).\n\n" + "filler\n\n".repeat(80) + "## Far down\n");
  await page.getByRole("link", { name: "down" }).click();
  await expect(page.locator(".lp-h2")).toBeInViewport();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.evaluate(() => { document.querySelector(".scroll")!.scrollTop = 0; });
  await page.getByText("bad", { exact: true }).click();
  await expect(page.getByText(/leads outside the vault/)).toBeVisible();
  await line(page, "Go").click({ position: { x: 5, y: 10 } });
  await page.keyboard.press("Home");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await expect.poll(() => seen(line(page, "Go"))).toContain("[there](Projects.md)");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page).toHaveURL(/\/Projects\.md$/);
  await page.goBack();
  await expect(page.locator(".lp-h2")).toBeInViewport(); // Back returns to the heading
  await page.evaluate(() => { document.querySelector(".scroll")!.scrollTop = 0; });
  await page.getByRole("link", { name: "there" }).click();
  await expect(page).toHaveURL(/\/Projects\.md$/);
});

test("T04: diagrams are drawn, a broken one says so, and none can run or load anything", async ({ app, page, vault }) => {
  const elsewhere: string[] = [];
  // The browser reports what the page's rules stopped too. Only that is allowed here.
  const outside = (url: string) => !url.startsWith(app.url) && !/^(data|blob):/.test(url);
  page.on("requestfailed", (r) => { if (outside(r.url()) && r.failure()?.errorText !== "csp") elsewhere.push(`${r.url()} ${r.failure()?.errorText}`); });
  page.on("response", (r) => { if (outside(r.url())) elsewhere.push(r.url()); });
  page.on("dialog", (d) => { elsewhere.push(`dialog ${d.message()}`); void d.dismiss(); });
  const block = (code: string) => `\`\`\`mermaid\n${code}\n\`\`\`\n\n`;
  await open(app, page, vault, block("flowchart LR\n  A[Upper valley] --> B")
    + block("flowchart LR\n  A[<img src=x onerror=\"window.pwned=1\">] --> B[<script>window.pwned=2</script>x]\n  click A href \"javascript:window.pwned=3\"\n  click B call alert(1)")
    + block("%%{init: {\"securityLevel\": \"loose\", \"htmlLabels\": true, \"themeCSS\": \"* { background: url(https://evil.example/a) }\", \"flowchart\": {\"htmlLabels\": true}}}%%\nflowchart LR\n  A[<iframe src='https://evil.example/b'></iframe>] --> B\n  style A fill:url(https://evil.example/c)")
    + block("flowchart LR\n  A@{ img: \"https://evil.example/d.png\", label: \"x\", w: 60, h: 60 }")
    + block("flowchart LR\n  A -->") + block(`flowchart LR\n${"  A --> B\n".repeat(2100)}`) + "The end\n");
  await show(page, "Read");
  const diagrams = page.locator("article .diagram");
  await expect(diagrams.first().locator("img")).toBeVisible({ timeout: 20_000 });
  await expect(diagrams.nth(4)).toContainText("This diagram cannot be drawn");
  await expect(diagrams.nth(4).locator("code")).toContainText("A -->");
  await expect(diagrams.nth(5)).toContainText("longer than 20,000 characters");
  await expect(page.locator("article .diagram").getByText("Drawing…")).toHaveCount(0, { timeout: 20_000 });
  expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
  expect(elsewhere).toEqual([]);
  for (const src of await page.locator("article .diagram img").evaluateAll((all) => all.map((i) => decodeURIComponent((i as HTMLImageElement).src)))) expect(src).not.toMatch(/<script|onerror=|javascript:|<iframe|<foreignObject/i);
  // Mermaid leaves nothing of its own on the page.
  expect(await page.locator("body > [id^=d], body > svg, body > iframe").count()).toBe(0);

  await diagrams.first().hover();
  await diagrams.first().getByRole("button", { name: "Show larger" }).click();
  const viewer = page.getByRole("dialog");
  const width = async () => (await viewer.locator("img").boundingBox())!.width;
  const before = await width();
  await viewer.getByRole("button", { name: "Larger" }).click();
  await expect.poll(width).toBeGreaterThan(before * 1.2);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  // The note with the broken diagram can still be edited and saved.
  await show(page, "Live");
  // Its long message does not make the note wider than the page.
  await expect(page.locator(".cm-content .diagram-problem").first()).toBeVisible();
  expect(await page.locator(".cm-content").evaluate((c) => c.getBoundingClientRect().width <= c.closest(".editor")!.getBoundingClientRect().width)).toBe(true);
  await page.locator(".cm-content").focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("still saves");
  await save(page);
  await expect.poll(() => app.disk("Test.md")).toMatch(/The end\nstill saves$/);
});

test("a diagram being typed keeps its last good drawing, and follows the theme", async ({ app, page, vault }) => {
  await open(app, page, vault, "```mermaid\nflowchart LR\n  A --> B\n```\n");
  const image = page.locator(".cm-content .diagram img");
  await expect(image).toBeVisible({ timeout: 20_000 });
  const first = await image.getAttribute("src");
  await image.click();
  await line(page, "A --> B").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" -->");
  await expect(page.locator(".diagram-problem")).toBeVisible();
  await expect(image).toHaveAttribute("src", first!);
  await page.keyboard.type(" C");
  await expect(page.locator(".diagram-problem")).toHaveCount(0);
  await expect(image).not.toHaveAttribute("src", first!);
  const light = await image.getAttribute("src");
  await page.evaluate(() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; });
  await expect(image).not.toHaveAttribute("src", light!);
});

test("pictures: paste, drop and choose files, shown at once and kept in the vault", async ({ app, page, vault }) => {
  await open(app, page, vault, "Start\n\nEnd\n", "Projects/Pictures.md");
  const pasted = `Pasted ${await page.evaluate(() => new Date().toLocaleDateString("sv"))}`; // every browser calls it image.png
  const link = `![${pasted}](../_attachments/${pasted.replaceAll(" ", "%20")}.png)`;
  await line(page, "Start").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
  await give(page, "paste", [{ name: "image.png", type: "image/png", data: png().toString("base64") }]);
  await expect(page.locator(".lp-picture img")).toBeVisible();
  await save(page);
  await expect.poll(() => app.disk("Projects/Pictures.md")).toBe(`Start ${link}\n\nEnd\n`);
  expect(readFileSync(join(app.folder, `_attachments/${pasted}.png`))).toEqual(png());
  await expect.poll(() => page.locator(".lp-picture img").evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBe(10);

  // Text wins when a program offers both, and a file that is not allowed changes nothing.
  await line(page, "End").click();
  await page.keyboard.press("End");
  await give(page, "paste", [{ name: "x.png", type: "image/png", data: png().toString("base64") }], " words");
  await expect(line(page, "End words")).toBeVisible();
  await give(page, "paste", [{ name: "run.exe", type: "", data: "AAAA" }]);
  await expect(page.getByText(/“run.exe” was not added/)).toBeVisible();
  await expect(page.locator(".uploading")).toHaveCount(0);

  await page.locator("input[type=file]").setInputFiles([{ name: "My plan (1).pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7") }, { name: `${pasted}.png`, mimeType: "image/png", buffer: Buffer.concat([png(), Buffer.from("x")]) }]);
  await expect(editor(page)).toContainText("My plan (1).pdf");
  await expect(page.locator(".uploading")).toHaveCount(0);
  await save(page);
  await expect.poll(() => app.disk("Projects/Pictures.md")).toBe(`Start ${link}\n\nEnd words[My plan (1).pdf](../_attachments/My%20plan%20%281%29.pdf)\n${link.replace(".png", "%202.png")}\n`);
  await give(page, "drop", [{ name: "drop.png", type: "image/png", data: png().toString("base64") }]);
  await expect(page.locator(".lp-picture img")).toHaveCount(3);
  await save(page);
  await expect.poll(() => app.disk("Projects/Pictures.md")).toContain("(../_attachments/drop.png)");
  await show(page, "Read");
  await expect(page.locator("article img")).toHaveCount(3);
  expect(readdirSync(join(app.folder, "_attachments")).sort()).toEqual(["My plan (1).pdf", `${pasted} 2.png`, `${pasted}.png`, "drop.png"]);

  // Files are listed in their folder, and renaming one that notes show says so first.
  await page.goto(`${app.url}/v/${vault.id}/_attachments/`);
  await page.getByRole("main").getByRole("button", { name: "Actions for drop.png" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByLabel("New name").fill("dropped.png");
  await expect(page.getByLabel("Update links in 1 note")).toBeChecked();
});

test("dragging moves an item, and Undo brings it back", async ({ app, page, vault }) => {
  await page.goto(`${app.url}/v/${vault.id}/Mixed.md`);
  const text = app.disk("Mixed.md");
  await page.getByRole("treeitem", { name: "Mixed" }).dragTo(page.getByRole("treeitem", { name: "Empty" }));
  await expect(page).toHaveURL(/\/Empty\/Mixed\.md$/);
  expect(app.disk("Empty/Mixed.md")).toBe(text);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page).toHaveURL(new RegExp(`${vault.id}/Mixed\\.md$`));
  expect(app.disk("Mixed.md")).toBe(text);
  expect(existsSync(join(app.folder, "Empty/Mixed.md"))).toBe(false);
  // A move that breaks links asks first.
  await page.goto(`${app.url}/v/${vault.id}/Projects/The%20Sacred%20Divide/`);
  await page.getByRole("main").locator("li", { hasText: "Timeline" }).dragTo(page.getByRole("main").locator("li", { hasText: "Characters" }));
  await expect(page.getByText("Links updated in 1 note.")).toBeVisible();
  expect(app.disk("Projects/The Sacred Divide/Story Bible.md")).toContain("(Characters/Timeline.md#early-years)");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => app.disk("Projects/The Sacred Divide/Story Bible.md")).toBe(NOTES["Projects/The Sacred Divide/Story Bible.md"]);
});

test("composing text, as for Japanese, is not cut short by the drawing", async ({ app, page, vault }) => {
  await open(app, page, vault, "**bold** x\n");
  await line(page, "bold").click();
  await page.keyboard.press("End");
  const cdp = await page.context().newCDPSession(page);
  for (const text of ["に", "にほ", "にほん"]) await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp.send("Input.insertText", { text: "日本" });
  await page.keyboard.type(" *ok*");
  await save(page);
  await expect.poll(() => app.disk("Test.md")).toBe("**bold** x日本 *ok*\n");
  await page.keyboard.press("Home");
  await expect(page.locator(".lp-em")).toHaveText("ok");
});

test("a very long note stays quick to type in", async ({ app, page, vault }) => {
  const part = "## Part\n\nSome **bold** text with a [link](Other.md) and `code`.\n\n- item\n  - nested\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n";
  await open(app, page, vault, part.repeat(8000), "Big.md"); // about 1 MB
  await page.locator(".cm-line", { hasText: "Some" }).first().click();
  await page.keyboard.press("End");
  const times = await page.evaluate(async () => {
    const all: number[] = [];
    for (let i = 0; i < 15; i++) {
      const start = performance.now();
      document.execCommand("insertText", false, "x");
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      all.push(performance.now() - start);
    }
    return all.sort((a, b) => a - b);
  });
  console.log("typing in 1 MB, ms per key: middle", Math.round(times[7]!), "slowest", Math.round(times.at(-1)!));
  expect(times[7]!).toBeLessThan(200);
  await save(page);
  await expect.poll(() => app.disk("Big.md").includes("code`.xxxxxxxxxxxxxxx\n"), { timeout: 15_000 }).toBe(true);
});
