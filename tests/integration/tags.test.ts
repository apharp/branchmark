import { afterAll, beforeAll, expect, it } from "vitest";
import { PASSWORD, makeServer, signIn } from "../helpers/vault.ts";

const server = await makeServer();
let andy: Awaited<ReturnType<typeof signIn>>;
let at: string;
beforeAll(async () => {
  for (const name of ["andy", "sam"]) await server.accounts.createUser(name, PASSWORD);
  andy = await signIn(server, "andy");
  at = `/vaults/${(await andy.call("POST", "/vaults", { name: "Notes" })).body.id}`;
  for (const [path, content] of Object.entries({ "a.md": "---\ntags: Project/House\n---\n#project/house #project/house/roof #todo\n", "b.md": "#project and #Project/garden\n", "c.md": "#project/house\n", "Sub/d 10.md": "#todo\n", "Sub/d 2.md": "#todo `#code`\n" }))
    await andy.call("POST", `${at}/notes`, { path, content });
});
afterAll(async () => { expect(server.errors).toEqual([]); await server.close(); });
const tags = async () => (await andy.call("GET", `${at}/tags`)).body.tags.map((t: { tag: string; notes: number }) => `${t.tag} ${t.notes}`);
const notes = async (tag: string) => (await andy.call("GET", `${at}/tags/notes?${new URLSearchParams({ tag })}`)).body.notes;

it("counts notes for a tag and those above it, whatever the capitals", async () => {
  expect(await tags()).toEqual(["project 3", "project/garden 1", "project/house 2", "project/house/roof 1", "todo 3"]);
  expect(await notes("#PROJECT")).toEqual(["a.md", "b.md", "c.md"]);
  expect(await notes("project/house")).toEqual(["a.md", "c.md"]);
  expect(await notes("todo")).toEqual(["a.md", "Sub/d 2.md", "Sub/d 10.md"]);
  expect([await notes("proj"), await notes("code"), await notes("")]).toEqual([[], [], []]);
});

it("keeps up with changes, and only shows them to people who can open the vault", async () => {
  const { revision } = (await andy.call("GET", `${at}/notes?path=b.md`)).body;
  await andy.call("POST", `${at}/trash`, { path: "b.md", kind: "note", expected: revision });
  expect((await tags())[0]).toBe("project 2");
  const sam = await signIn(server, "sam");
  for (const url of [`${at}/tags`, `${at}/tags/notes?tag=todo`]) expect((await sam.call("GET", url)).status).toBe(404);
});
