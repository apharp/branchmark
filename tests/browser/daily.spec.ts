import { editor, expect, test } from "./app.ts";

test("today's note and a document from a template", async ({ app, page, vault }) => {
  await vault.api("POST", `/vaults/${vault.id}/notes`, { path: "Templates/Day.md", content: "# {{date:dddd}}\n\n- [ ] Plan {{title}}\n" });
  await page.clock.install({ time: new Date(2027, 0, 3, 23, 30) });
  await page.goto(`${app.url}/settings/${vault.id}/vault`);
  const settings = page.getByRole("region", { name: "Templates and daily notes" });
  await expect(settings.getByLabel("Daily notes folder")).toHaveValue("Daily");
  await settings.getByLabel("Name of a daily note").fill("YYYY/ww");
  await expect(settings.getByRole("button", { name: "Save" })).toBeDisabled();
  await settings.getByLabel("Name of a daily note").fill("YYYY/MM-DD");
  await expect(settings).toContainText("Daily/2027/01-03");
  await settings.getByLabel("Daily notes start from").selectOption("Day");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Today’s note" }).click();
  await expect(page).toHaveURL(/Daily\/2027\/01-03\.md$/);
  await expect(editor(page)).toContainText("Plan 01-03");
  expect(app.disk("Daily/2027/01-03.md")).toBe("# Sunday\n\n- [ ] Plan 01-03\n");
  // The second time opens the same note, with what was written since.
  app.write("Daily/2027/01-03.md", "changed\n");
  await page.goto(`${app.url}/v/${vault.id}/Mixed.md`);
  await page.getByRole("button", { name: "Today’s note" }).click();
  await expect(editor(page)).toContainText("changed");

  await page.getByRole("button", { name: "New document" }).first().click();
  await page.getByLabel("Name").fill("Trip");
  await page.getByLabel("Start from").selectOption("Day");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(editor(page)).toContainText("Plan Trip");
});
