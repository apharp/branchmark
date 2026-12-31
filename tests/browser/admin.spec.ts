import { makeProvider } from "../helpers/provider.ts";
import { PASSWORD, editor, expect, save, test } from "./app.ts";

const OTHER = "another long password";

test("steady typing is saved at least every 10 minutes", async ({ app, page, vault }) => {
  await page.clock.install();
  await page.goto(`${app.url}/v/${vault.id}/Projects.md`);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  const before = app.disk("Projects.md");
  for (let i = 0; i < 12; i++) { await page.keyboard.type("x"); await page.clock.runFor(45_000); }
  expect(app.disk("Projects.md")).toBe(before);
  for (let i = 0; i < 2; i++) { await page.keyboard.type("x"); await page.clock.runFor(45_000); }
  await expect.poll(() => app.disk("Projects.md")).toContain("xxxxxxxxxxxx");
});

test("saving by hand keeps drafts, marks them, and saves only when told to", async ({ app, page, vault }) => {
  await page.goto(`${app.url}/settings/${vault.id}`);
  await page.getByRole("radio", { name: /Manual/ }).click();
  await expect(page.getByRole("radio", { name: /Manual/ })).toBeChecked();
  await page.goto(`${app.url}/v/${vault.id}/Projects.md`);
  const before = app.disk("Projects.md");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("my draft");
  await expect(page.getByRole("status").first()).toHaveText("Not saved yet");
  const row = page.getByRole("treeitem", { name: "Projects", exact: true }).last();
  await expect(row.getByRole("img", { name: "Not saved" })).toBeVisible();
  // Leaving the note, and closing the page without a question, keep the draft and save nothing.
  await page.getByRole("treeitem", { name: "Mixed" }).getByRole("button").first().click();
  await expect(editor(page)).toContainText("fourth");
  await expect(row.getByRole("img", { name: "Not saved" })).toBeVisible();
  await page.reload();
  expect(app.disk("Projects.md")).toBe(before);

  // It cannot be lost to the trash, and goes along when the note is renamed.
  const actions = async (name: string, action: string) => {
    await page.getByRole("treeitem", { name, exact: true }).last().hover();
    await page.getByRole("button", { name: `Actions for ${name}` }).last().click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await actions("Projects", "Move to trash");
  await expect(page.getByText("has edits that are not saved")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await actions("Projects", "Rename");
  await page.getByLabel("New name").fill("Plans");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await page.getByRole("treeitem", { name: "Plans" }).getByRole("button").first().click();
  await expect(editor(page)).toContainText("my draft");
  expect(app.disk("Plans.md")).toBe(before);

  await page.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard" }).click();
  await expect(editor(page)).not.toContainText("my draft");
  await expect(page.getByRole("img", { name: "Not saved" })).toHaveCount(0);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("kept");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => app.disk("Plans.md")).toBe(`${before}kept`);
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page.keyboard.type("!");
  await save(page);
  await expect.poll(() => app.disk("Plans.md")).toBe(`${before}kept!`);
});

test("an administrator adds someone, shares a vault with them, and takes it away again", async ({ app, page, vault, browser }) => {
  await page.goto(`${app.url}/settings/${vault.id}/users`);
  await page.getByRole("button", { name: "Add a user" }).click();
  await page.getByLabel("Username").fill("sam");
  await page.getByLabel("Password").fill(OTHER);
  await page.getByRole("dialog").getByRole("button", { name: "Add user" }).click();
  await expect(page.getByText("Added.")).toBeVisible();
  await page.getByRole("link", { name: "Vaults", exact: true }).click();
  await page.getByRole("button", { name: "Manage Sample" }).click();
  await page.getByRole("button", { name: "Share with someone" }).click();
  await page.getByLabel("Username").fill("sam");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByLabel("What sam may do")).toHaveValue("read");

  const other = await browser.newContext();
  const theirs = await other.newPage();
  await theirs.goto(app.url);
  await theirs.getByLabel("Username").fill("sam");
  await theirs.getByLabel("Password").fill(OTHER);
  await theirs.getByRole("button", { name: "Sign in" }).click();
  await theirs.getByRole("treeitem", { name: "Mixed" }).getByRole("button").first().click();
  await expect(theirs.getByText("You can only read this vault")).toBeVisible();
  await expect(theirs.getByRole("button", { name: "New document" })).toHaveCount(0);
  await theirs.goto(`${app.url}/settings/${vault.id}/users`);
  await expect(theirs.getByRole("heading", { name: "Saving notes" })).toBeVisible(); // no page for them
  await expect(theirs.getByRole("link", { name: "Server" })).toHaveCount(0);

  await page.getByLabel("What sam may do").selectOption("edit");
  await expect(page.getByText("Changed what sam may do.")).toBeVisible();
  await theirs.goto(`${app.url}/v/${vault.id}/Mixed.md`);
  await expect(theirs.getByRole("button", { name: "New document" })).toBeVisible();
  await page.getByRole("button", { name: "Remove sam" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Removed.")).toBeVisible();
  await theirs.goto(app.url);
  await expect(theirs.getByRole("heading", { name: "Where are your notes?" })).toBeVisible();
  await other.close();
});

test("a vault is renamed, removed and put back, and the server page sums it up", async ({ app, page, vault }) => {
  await page.goto(`${app.url}/settings/${vault.id}/vault`);
  await page.getByLabel("Name").fill("My notes");
  await page.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByRole("heading", { name: "My notes" })).toBeVisible();
  await page.getByRole("button", { name: "Set up a copy" }).click();
  await expect(page.locator(".secret")).toContainText("ssh-ed25519 ");
  await page.getByLabel("Repository address").fill("not an address");
  await page.getByRole("button", { name: "Check and start" }).click();
  await expect(page.getByRole("alert")).toContainText("Use the repository's SSH address");
  await page.getByRole("link", { name: "Server" }).click();
  await expect(page.getByText(/^Branchmark 2\.\d/)).toBeVisible();
  await expect(page.getByText("Working, with nothing waiting")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1360);

  await page.goto(`${app.url}/settings/${vault.id}/vault`);
  await page.getByRole("button", { name: "Remove from Branchmark" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("heading", { name: "Where are your notes?" })).toBeVisible(); // it was the only one
  expect(app.disk("Projects.md")).toContain("named like a folder");
  await page.getByRole("button", { name: "Put back My notes" }).click();
  await expect(page.getByRole("treeitem", { name: "Mixed" })).toBeVisible();
});

test("changing the password in Settings", async ({ app, page, vault }) => {
  await page.goto(`${app.url}/settings/${vault.id}`);
  await page.getByRole("button", { name: "Change password" }).click();
  await page.getByLabel("Present password").fill("not the password");
  await page.getByLabel("New password", { exact: true }).fill(OTHER);
  await page.getByLabel("New password again").fill(OTHER);
  await page.getByRole("dialog").getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toHaveText("That is not your present password.");
  await page.getByLabel("Present password").fill(PASSWORD);
  await page.getByRole("dialog").getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Signing in" })).toBeVisible();
});

const provided = test.extend<{}, { provider: Awaited<ReturnType<typeof makeProvider>> }>({
  provider: [async ({}, use) => { const provider = await makeProvider(); await use(provider); await provider.close(); }, { scope: "worker" }],
  serverEnv: async ({ provider }, use) => use({ OIDC_ISSUER: provider.issuer, OIDC_CLIENT_ID: "branchmark", OIDC_NAME: "Pocket ID" }),
});
provided("signing in through a provider, after connecting it", async ({ app, page, vault }) => {
  provided.skip(!!process.env.IMAGE, "the container cannot reach the test provider on this computer");
  await page.goto(`${app.url}/settings/${vault.id}`);
  await page.getByRole("button", { name: "Connect" }).click();
  await page.getByLabel("Your Branchmark password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Connected. You can use it the next time you sign in.")).toBeVisible();
  await page.getByRole("button", { name: "Vaults and settings" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in with Pocket ID" }).click();
  await expect(page.getByRole("tree")).toBeVisible();
  // An app that asks to be let in is not forgotten on the way to the provider and back.
  await page.request.delete(`${app.url}/api/session`, { headers: { origin: app.url } });
  await page.goto(`${app.url}/oauth/authorize?client_id=nobody&redirect_uri=x`);
  await page.getByRole("button", { name: "Sign in with Pocket ID" }).click();
  await expect(page.getByText("This app did not say who it is")).toBeVisible();
  expect(new URL(page.url()).search).toBe("?client_id=nobody&redirect_uri=x");
  await page.goto(`${app.url}/settings/${vault.id}`);
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in with Pocket ID" }).click();
  await expect(page.getByText("That account is not connected to anyone here.")).toBeVisible();
});
