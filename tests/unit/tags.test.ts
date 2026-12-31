import { describe, expect, it } from "vitest";
import { findConnections, findLinks } from "../../src/server/links/parse.ts";
import { cleanTag, tagEnd, tagKey } from "../../src/shared/tags.ts";

const tags = (text: string) => findConnections(text).tags;

describe("tags", () => {
  it("finds tags in text, as Obsidian does", () => {
    expect(tags("#one and #two/three, (#not) a#not #4 #4th #ünï-c_d #🌱.\n\n- #list\n\n> #quote\n\n# Title #head\n\n| #cell |\n| --- |\n| #body |")).toEqual(["one", "two/three", "4th", "ünï-c_d", "🌱", "list", "quote", "head", "cell", "body"]);
    expect(tags("#a #a #A")).toEqual(["a", "A"]);
    expect(tags("#open/ #/x//y")).toEqual(["open", "x/y"]);
    expect(tags("#1/2 # x ## y #\n#")).toEqual([]);
  });

  it("leaves code, comments, addresses, formulas and escaped marks alone", () => {
    expect(tags("`a #no` \\#no\n\n```\n#no\n```\n\n    #no\n\n<!-- #no -->\n\n$x #no$ https://x.test/ #yes [a](b.md#no) [[c#no]] <https://x.test/#no>")).toEqual(["yes"]);
  });

  it("reads them from properties, as a list or as words", () => {
    expect(tags("---\ntags: [world, \"#map/old\", 2024]\ntag: x, y z\n---\ntext #in")).toEqual(["world", "map/old", "2024", "x", "y", "z", "in"]);
    expect(tags("---\ntags: {bad\n---\n")).toEqual([]);
    expect(tags("---\ntitle: tags\n---\n")).toEqual([]);
  });

  it("ignores endless ones, which would hold up the server", () => {
    const long = "a/".repeat(500_000);
    expect(tags(`---\ntags: [${"b/".repeat(200)}]\n---\n#${long} #ok`)).toEqual(["ok"]);
  });

  it("changes nothing about links", () => {
    expect(findLinks("#a [[Note]] #b [x](y.md)").map((l) => l.path)).toEqual(["Note", "y.md"]);
  });

  it("agrees between the editor and the server", () => {
    for (const [text, end] of [["#a b", 2], ["#a/b-c_d.", 8], ["#12", -1], ["#", -1], ["x#a", -1]] as const) expect(tagEnd(text, text.indexOf("#")), text).toBe(end);
    expect([cleanTag("#A//b/"), tagKey("#É")]).toEqual(["A/b", "é"]);
  });
});
