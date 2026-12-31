import { test, expect, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { clientUrl, parseClient } from "../../src/server/auth/clients.ts";
import { createApp } from "../../src/server/http/app.ts";
import { PASSWORD, makeSite } from "../helpers/vault.ts";

const ID = "https://claude.example/oauth/client";
const VERIFIER = "v".repeat(43);

/** The server runs inside the test, because the app that asks is made up. */
async function start() {
  const port = await new Promise<number>((resolve) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });
  const site = makeSite();
  const origin = `http://localhost:${port}`;
  const errors: unknown[] = [];
  const app = await createApp({ origin, hosts: ["localhost"], trustedProxies: [] }, site.accounts, site.vaults, (_, e) => { errors.push(e); }, undefined, { web: join(import.meta.dirname, "../../dist/web"),
    readClient: async (id) => parseClient(clientUrl(id), JSON.stringify({ client_id: ID, client_name: "Claude", redirect_uris: ["https://claude.example/callback", "http://localhost/callback"] })) });
  const user = await site.accounts.createUser("andy", PASSWORD);
  const { id } = await site.vaults.create(user.id, "Work");
  await app.listen({ host: "127.0.0.1", port });
  const address = (redirect: string) => `${origin}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: ID, redirect_uri: redirect, state: "xyz", code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"), code_challenge_method: "S256", resource: `${origin}/mcp` })}`;
  return { ...site, origin, app, address, vaultId: id, stop: async () => { await app.close(); await site.vaults.close(); site.accounts.close(); expect(errors).toEqual([]); } };
}
/** Stands in for the app's own site, and returns what it was sent. */
async function answer(page: Page, press: () => Promise<void>) {
  await page.route("https://claude.example/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Back in the app</h1>" }));
  await press();
  await page.waitForURL("https://claude.example/callback?**");
  return new URL(page.url()).searchParams;
}

test("an AI app asks, the person signs in and chooses, and can end it", async ({ page }) => {
  test.skip(!!process.env.IMAGE, "Runs the source.");
  const s = await start();
  await page.goto(s.address("https://claude.example/callback"));
  await page.getByLabel("Username").fill("andy");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Let Claude use your notes?" })).toBeVisible();
  await expect(page.getByText("It belongs to the site claude.example")).toBeVisible();
  await expect(page.getByLabel("Read and search")).toBeChecked();
  await page.getByLabel(/Read, create and edit/).check();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  const got = await answer(page, () => page.getByRole("button", { name: "Allow" }).click());
  expect([got.get("state"), got.get("iss")]).toEqual(["xyz", s.origin]);
  const reply = await page.request.post(`${s.origin}/oauth/token`, { form: { grant_type: "authorization_code", client_id: ID, code: got.get("code")!, code_verifier: VERIFIER, redirect_uri: "https://claude.example/callback", resource: `${s.origin}/mcp` } });
  const { access_token } = await reply.json();
  expect(s.accounts.findGrant(`Bearer ${access_token}`)).toMatchObject({ vaultId: s.vaultId, access: "edit", files: false });

  await page.goto(`${s.origin}/settings/${s.vaultId}/ai`);
  await expect(page.getByText("Connected by signing in, from claude.example")).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Disconnected.")).toBeVisible();
  expect(s.accounts.findGrant(`Bearer ${access_token}`)).toBeNull();

  // Saying no, an app on this device, and a link that somebody tampered with.
  await page.goto(s.address("http://localhost:3118/callback"));
  await expect(page.getByText("Branchmark cannot check that")).toBeVisible();
  await page.goto(s.address("https://claude.example/callback"));
  expect((await answer(page, () => page.getByRole("button", { name: "Cancel" }).click())).get("error")).toBe("access_denied");
  await page.goto(s.address("https://evil.example/callback"));
  await expect(page.getByRole("heading", { name: "This app can’t be connected" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Allow" })).toHaveCount(0);
  await s.stop();
});
