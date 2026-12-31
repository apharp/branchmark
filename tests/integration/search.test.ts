import { readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SearchIndex, matchExpression } from "../../src/server/search/index.ts";
import { Vault } from "../../src/server/vault/vault.ts";
import { makeVault } from "../helpers/vault.ts";

async function makeIndex(files: Record<string, string>) {
  const made = makeVault(files);
  const vault = await Vault.open(made.root, made.state);
  const index = new SearchIndex(made.root, made.state);
  vault.subscribe((e) => index.note(e));
  const paths = async (query: string, folder?: string) => (await index.search({ query, ...(folder !== undefined && { folder }) })).results.map((r) => r.path);
  return { ...made, vault, index, paths };
}

describe("search", () => {
  it("finds names, folders, headings, tags and text, ranked, with marked snippets", async () => {
    const { index, paths, state } = await makeIndex({
      "Projects/Café Menu.md": "Soup and bread\n",
      "Projects/Body.md": "This mentions a menu once among many other words\n",
      "Head.md": "---\ntags: [recipes, winter]\n---\n# Menu ideas\n\nStew\n",
      "Other.md": "---\ntags: {bad\n---\nnothing\n",
    });
    expect((await paths("menu")).sort()).toEqual(["Head.md", "Projects/Body.md", "Projects/Café Menu.md"]);
    expect((await paths("menu"))[0]).toBe("Projects/Café Menu.md");
    expect((await paths("menu"))[2]).toBe("Projects/Body.md");
    expect(await paths("cafe")).toEqual(["Projects/Café Menu.md"]);
    expect(await paths("winter ste")).toEqual(["Head.md"]);
    expect(await paths("menu", "Projects")).not.toContain("Head.md");
    expect(await paths('"many other"')).toEqual(["Projects/Body.md"]);
    expect(await paths('"many oth"')).toEqual([]);
    const { results: [hit] } = await index.search({ query: "soup" });
    expect(hit!.matches.map(([a, b]) => hit!.snippet.slice(a, b))).toEqual(["Soup"]);
    const first = await index.search({ query: "menu", limit: 2 });
    const rest = await index.search({ query: "menu", limit: 2, offset: 2 });
    expect([first.more, first.results.length, rest.more, rest.results.length]).toEqual([true, 2, false, 1]);
    expect(statSync(join(state, "search.sqlite")).mode & 0o777).toBe(0o600);
    await index.close();
  });

  it("treats a query as words, never as search syntax", async () => {
    const { index, paths } = await makeIndex({ "a.md": "fox AND near c++ v1.2 100%\n", "100_a/b.md": "fox\n", "100xa/c.md": "fox\n" });
    for (const query of ["", "  ", '"', "*", "++", "(", "-"]) expect(await paths(query)).toEqual([]);
    for (const query of ["AND", "near", "c++", "v1.2", "100%", "fox*", 'fox "near']) expect(await paths(query)).toContain("a.md");
    for (const query of ["name:fox OR x", "fox) OR (a", "NOT fox", "{name}: fox", "a\0b"]) await paths(query);
    expect(await paths("fox", "100_a")).toEqual(["100_a/b.md"]);
    await expect(paths("fox", "../x")).rejects.toMatchObject({ code: "PATH_INVALID" });
    expect(matchExpression('say "hello there" ann')).toBe('"say"* "hello there" "ann"*');
    await index.close();
  });

  it("skips hidden items and links, and survives a damaged or old index", async () => {
    const { index, paths, root, state } = await makeIndex({ "a.md": "fox\n", ".private/b.md": "fox\n", "c.txt": "fox\n" });
    symlinkSync(join(root, "a.md"), join(root, "link.md"));
    writeFileSync(join(root, "bad.md"), Uint8Array.of(0x66, 0x6f, 0x78, 0xff));
    expect(await paths("fox")).toEqual(["a.md"]);
    expect(await paths("bad")).toEqual(["bad.md"]);
    await index.close();
    for (const damage of ["not a database at all, just text ".repeat(50), ""]) {
      writeFileSync(join(state, "search.sqlite"), damage);
      const again = new SearchIndex(root, state);
      expect((await again.search({ query: "fox" })).results).toHaveLength(1);
      await again.close();
    }
    rmSync(join(root, "a.md"));
    const reopened = new SearchIndex(root, state);
    expect((await reopened.search({ query: "fox" })).results).toEqual([]);
    writeFileSync(join(root, "a.md"), "wolf\n");
    await reopened.rebuild();
    expect((await reopened.search({ query: "wolf" })).results).toHaveLength(1);
    expect(readFileSync(join(root, "a.md"), "utf8")).toBe("wolf\n");
    await reopened.close();
  });
});
