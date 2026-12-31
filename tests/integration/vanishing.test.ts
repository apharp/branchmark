import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Vault } from "../../src/server/vault/vault.ts";
import { makeVault } from "../helpers/vault.ts";

/** Another program that removes these right before Branchmark looks at them. */
const doomed = vi.hoisted(() => new Set<string>());
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const first = <F extends (path: any, ...rest: any[]) => unknown>(f: F) => ((path: any, ...rest: any[]) => { if (doomed.delete(String(path))) rmSync(path, { recursive: true }); return f(path, ...rest); }) as F;
  return { ...real, lstat: first(real.lstat), readdir: first(real.readdir as any) };
});

it("a check for outside changes copes with files and folders that vanish meanwhile", async () => {
  const v = makeVault({ "kept.md": "kept\n", "gone.md": "gone\n", "Folder/a.md": "a\n" });
  const vault = await Vault.open(v.root, v.state);
  v.write("new.md", "new\n");
  for (const path of ["gone.md", "new.md", "Folder"]) doomed.add(join(vault.root, path));
  const { waiting, held } = await vault.listOutside();
  expect([...doomed]).toEqual([]);
  expect(waiting).toEqual([]);
  expect(held.map((c) => `${c.change} ${c.path}`).sort()).toEqual(["deleted Folder/a.md", "deleted gone.md"]);
});

it("but a vault that is not there is an error, not a list of deletions", async () => {
  const v = makeVault({ "a.md": "a\n" });
  const vault = await Vault.open(v.root, v.state);
  doomed.add(vault.root);
  await expect(vault.listOutside()).rejects.toThrow();
});
