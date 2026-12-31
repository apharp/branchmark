import { editor, expect, save, show, test } from "./app.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("links between notes: draw, follow, make a missing note, and see what links back", async ({ app, page, vault }) => {
  app.write("pics/dot.png", PNG);
  await vault.api("POST", `/vaults/${vault.id}/notes`, { path: "Hub.md", content: "---\nup: \"[[Protagonist]]\"\n---\n\nSee [[Timeline#Early years|the years]] and [[deep]] and [[Projects/Nothing yet]].\n\n![[dot.png|40]]\n\n| a |\n| --- |\n| [[Story Bible\\|book]] |\n\nend\n" });
  await page.goto(`${app.url}/v/${vault.id}/Hub.md`);
  const text = editor(page);
  await expect(text).toContainText("See the years and deep and Projects/Nothing yet.");
  await expect(text.locator("a.lp-missing")).toHaveText("Projects/Nothing yet");
  await expect(text.getByRole("link", { name: "book" })).toBeVisible();
  await expect(text.getByRole("link", { name: "Protagonist" })).toBeVisible();
  await expect(text.locator("img.shown")).toHaveAttribute("width", "40");
  await expect.poll(() => text.locator("img.shown").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);

  await show(page, "Read");
  const article = page.locator("article");
  await expect(article.getByRole("button", { name: "Projects/Nothing yet" })).toBeVisible();
  await article.getByRole("link", { name: "the years" }).click();
  await expect(page).toHaveURL(/Timeline\.md#Early%20years$/);
  await page.goBack();
  await show(page, "Live");
  await text.getByText("the years").click();
  await expect(page).toHaveURL(/Timeline\.md#Early%20years$/);
  await page.getByRole("button", { name: "Links to this note" }).click();
  const back = page.getByRole("complementary", { name: "Links to this note" });
  await expect(back.getByRole("link")).toHaveCount(2); // the sample's Markdown link counts too
  await back.getByRole("link", { name: "Hub" }).click();
  await expect(back).toContainText("No other note links here yet");

  await text.locator("a.lp-missing").click();
  await expect(page.getByLabel("Name")).toHaveValue("Nothing yet");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/Projects\/Nothing%20yet\.md$/);
  await page.goBack();
  await expect(text).toContainText("Nothing yet");
  await expect(text.locator("a.lp-missing")).toHaveCount(0);
});

test("offers notes and headings while a link is typed", async ({ app, page, vault }) => {
  await vault.api("POST", `/vaults/${vault.id}/notes`, { path: "New.md", content: "" });
  await page.goto(`${app.url}/v/${vault.id}/New.md`);
  await editor(page).click();
  await page.keyboard.type("Go to [[time");
  const options = page.locator(".cm-tooltip-autocomplete [role=option]");
  await expect(options).toHaveText([/^TimelineProjects\/The Sacred Divide$/]);
  await page.waitForTimeout(100); // the list ignores keys for a moment, so that it is not used by accident
  await page.keyboard.press("Enter");
  await page.keyboard.type(" then [[Timeline#ear");
  await expect(options).toHaveText([/^Early years/]);
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await page.keyboard.type(".");
  await save(page);
  await expect.poll(() => app.disk("New.md")).toBe("Go to [[Timeline]] then [[Timeline#Early years]].");
  await page.keyboard.type(" ");
  await page.getByRole("button", { name: "Link to a note" }).click();
  await page.keyboard.type("überb");
  await expect(options).toHaveCount(1);
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await save(page);
  await expect.poll(() => app.disk("New.md")).toBe("Go to [[Timeline]] then [[Timeline#Early years]]. [[Überblick – été]]");
});

test("a rename updates links, also in the open note, and Recent changes undoes it", async ({ app, page, vault }) => {
  await vault.api("POST", `/vaults/${vault.id}/notes`, { path: "Hub.md", content: "[[Timeline]]\n" });
  await page.goto(`${app.url}/v/${vault.id}/Hub.md`);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("typed just now");
  await save(page);
  await expect.poll(() => app.disk("Hub.md")).toContain("typed just now");
  const about = await vault.api("GET", `/vaults/${vault.id}/notes?path=${encodeURIComponent("Projects/The Sacred Divide/Timeline.md")}`);
  const { links } = await vault.api("POST", `/vaults/${vault.id}/move`, { path: about.path, kind: "note", expected: about.revision, to: "Projects/Dates.md" });
  expect(links).toMatchObject({ left: [], pending: false });
  await expect(editor(page)).toContainText("Dates");
  expect(app.disk("Hub.md")).toBe("[[Dates]]\ntyped just now");

  await page.getByRole("button", { name: "Vaults and settings" }).click();
  await page.getByRole("menuitem", { name: "Recent changes" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "Moved Projects/The Sacred Divide/Timeline to Projects/Dates" });
  await expect(row).toContainText("Links updated in 2 notes");
  await row.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => app.disk("Hub.md")).toBe("[[Timeline]]\ntyped just now");
  await expect(page.getByText("Moved Projects/Dates to Projects/The Sacred Divide/Timeline")).toBeVisible();

  const edit = page.getByRole("listitem").filter({ hasText: "Edited Hub" }).first();
  await edit.getByRole("button", { name: "Show" }).click();
  await expect(edit.locator(".diff")).toContainText("typed just now");
  await page.getByRole("button", { name: "By AI" }).click();
  await expect(page.getByText("No such changes are recorded in this vault.")).toBeVisible();
});

test("broken links are listed, and emptying the trash says what is lost", async ({ app, page, vault }) => {
  const at = `/vaults/${vault.id}`;
  await vault.api("POST", `${at}/notes`, { path: "Hub.md", content: "ok [[Timeline]]\n[[Nowhere]] and [x](gone.md)\n" });
  await page.goto(`${app.url}/links/${vault.id}`);
  await expect(page.getByText("2 broken links in 1 note.")).toBeVisible();
  await expect(page.getByText("Line 2: [[Nowhere]] and [x](gone.md)")).toHaveCount(2);

  app.write("Projects/loose.log", "only copy");
  const folder = await vault.api("GET", `${at}/folders/inspect?path=Projects`);
  expect(folder.others).toContain("loose.log");
  await vault.api("POST", `${at}/trash`, { path: "Projects", kind: "folder", expected: folder.revision });
  await page.goto(`${app.url}/trash/${vault.id}`);
  await page.getByRole("button", { name: "Empty the trash" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Gone for good: 1 file");
  await expect(dialog).toContainText("Projects/loose.log");
  await expect(dialog).toContainText("Stays in the vault’s history: 3 files");
  await dialog.getByRole("button", { name: "Empty the trash" }).click();
  await expect(page.getByText("Notes, folders and files you move to the trash appear here.")).toBeVisible();
  await page.goto(`${app.url}/recent/${vault.id}`);
  await page.getByRole("listitem").filter({ hasText: "Moved Projects to the trash" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => { try { return app.disk("Projects/The Sacred Divide/Timeline.md"); } catch { return ""; } }).toContain("# Timeline");
});

test("browsing by tag, from a note and from the menu", async ({ app, page, vault }) => {
  await vault.api("POST", `/vaults/${vault.id}/notes`, { path: "Roof.md", content: "---\ntags: [home]\n---\n\nFix it. #project/house [a #inner link](Mixed.md)\n\nend\n" });
  await vault.api("POST", `/vaults/${vault.id}/notes`, { path: "Garden.md", content: "Plant. #project/garden\n" });
  await page.goto(`${app.url}/v/${vault.id}/Roof.md`);
  await editor(page).getByRole("link", { name: "#project/house" }).click();
  await expect(page.getByRole("heading", { name: "#project/house" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Notes" }).getByRole("link")).toHaveText([/Roof/]);
  await page.getByRole("navigation", { name: "Tags above this one" }).getByRole("link", { name: "project", exact: true }).click();
  await expect(page.getByRole("region", { name: "Notes" }).getByRole("link")).toHaveText([/Garden/, /Roof/]);
  await page.getByRole("list", { name: "Tags below this one" }).getByRole("link", { name: /garden/ }).click();
  await page.getByRole("region", { name: "Notes" }).getByRole("link", { name: /Garden/ }).click();
  await show(page, "Read");
  await page.locator("article").getByRole("link", { name: "#project/garden" }).click();
  await expect(page).toHaveURL(/\/tags\/[^/]+\/project\/garden$/);

  await page.goto(`${app.url}/v/${vault.id}/Roof.md`);
  await page.locator("article").getByRole("link", { name: "home" }).click();
  await expect(page.getByRole("heading", { name: "#home" })).toBeVisible();
  await page.getByRole("button", { name: "Vaults and settings" }).click();
  await page.getByRole("menuitem", { name: "Tags" }).click();
  await expect(page.getByRole("list", { name: "Tags" }).getByRole("link")).toHaveText([/#home/, /#inner/, /#project2 notes/, /garden/, /house/, /#reference/, /#world/]);
  // Typing a tag does not change the note's text, and the tag's Markdown shows as it is.
  await page.goto(`${app.url}/v/${vault.id}/Garden.md`);
  await show(page, "Live");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("more #new-tag here");
  await expect(editor(page).locator("a.lp-tag").last()).toHaveText("#new-tag");
  await save(page);
  await expect.poll(() => app.disk("Garden.md")).toBe("Plant. #project/garden\nmore #new-tag here");
});
