import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PASSWORD, makeServer, signIn } from "../helpers/vault.ts";

it("takes the folders from the owner, or else from Obsidian, or else its own", async () => {
  const server = await makeServer();
  for (const name of ["andy", "sam"]) await server.accounts.createUser(name, PASSWORD);
  const [andy, sam] = [await signIn(server, "andy"), await signIn(server, "sam")];
  const at = `/vaults/${(await andy.call("POST", "/vaults", { name: "Notes" })).body.id}`;
  const get = async () => (await andy.call("GET", `${at}/templates`)).body;
  const DEFAULT = { templates: "Templates", daily: "Daily", dailyName: "YYYY-MM-DD", dailyTemplate: null };
  expect(await get()).toEqual({ layout: DEFAULT, templates: [] });
  for (const path of ["Templates/Meeting.md", "Templates/Work/Plan.md", "Else/X.md"]) await andy.call("POST", `${at}/notes`, { path, content: "x\n" });
  expect((await get()).templates).toEqual(["Templates/Meeting.md", "Templates/Work/Plan.md"]);

  const hidden = join(server.root, "notes", ".obsidian");
  mkdirSync(hidden);
  writeFileSync(join(hidden, "daily-notes.json"), JSON.stringify({ folder: "Else", format: "YYYY/MM-DD", template: "Else/X" }));
  writeFileSync(join(hidden, "templates.json"), JSON.stringify({ folder: "Else" }));
  expect(await get()).toEqual({ layout: { templates: "Else", daily: "Else", dailyName: "YYYY/MM-DD", dailyTemplate: "Else/X.md" }, templates: ["Else/X.md"] });
  for (const bad of ["not json", "[]", "null", JSON.stringify({ folder: "../up" }), JSON.stringify({ format: "ww" })]) {
    writeFileSync(join(hidden, "daily-notes.json"), bad);
    expect((await get()).layout.dailyName, bad).toBe("YYYY-MM-DD");
    expect((await get()).layout.daily, bad).not.toContain("..");
  }

  const mine = { templates: " /Else/ ", daily: "", dailyName: "[Day] YYYY-MM-DD", dailyTemplate: "Else/X.md" };
  const clean = { ...mine, templates: "Else" };
  expect((await andy.call("PATCH", at, { layout: mine })).body).toEqual({ layout: clean });
  expect((await get()).layout).toEqual(clean);
  for (const change of [{ dailyName: "YYYY" }, { dailyName: "../YYYY-MM-DD" }, { daily: "../x" }, { templates: ".git" }, { dailyTemplate: "Else" }, { extra: 1 }])
    expect((await andy.call("PATCH", at, { layout: { ...mine, ...change } })).status, JSON.stringify(change)).toBe(400);
  expect((await get()).layout).toEqual(clean);

  // Someone it is shared with uses the same folders, and cannot change them.
  expect((await sam.call("GET", `${at}/templates`)).status).toBe(404);
  await andy.call("POST", `${at}/members`, { username: "sam", access: "edit" });
  expect((await sam.call("GET", `${at}/templates`)).body.layout).toEqual(clean);
  expect((await sam.call("PATCH", at, { layout: mine })).status).toBe(403);
  symlinkSync(server.state, join(server.root, "notes", "Linked"));
  await andy.call("PATCH", at, { layout: { ...mine, templates: "Linked" } });
  expect((await get()).templates).toEqual([]);
  expect(server.errors).toEqual([]);
  await server.close();
});
