import { describe, expect, it } from "vitest";
import { Names } from "../../src/server/links/names.ts";
import { findLinks } from "../../src/server/links/parse.ts";
import { readWiki, wikiEnd, wikiText } from "../../src/shared/wiki.ts";

const targets = (text: string) => findLinks(text).map((l) => (l.kind === "wiki" ? "" : `${l.kind}:`) + l.path);

// Every expected result here was compared with Obsidian 1.16.2.
describe("finding links", () => {
  it.each<[string, string[]]>([
    ["[[A]] and ![[img.png|100]] and [[ B |label]] and [[C#Head|x]]", ["A", "img.png", "B", "C"]],
    ["[[a[[b]] [[[A]] [[A]]] [[a]b]]", ["b", "[A", "A", "a]b"]],
    ["[[]] \\[[A]] [[ ]] [[one\ntwo]] [[#Here]]", []],
    ["`[[A]]` ``` [[B]] ```\n\n```\n[[C]]\n```\n\n    [[D]]\n\n<!-- [[E]] -->\n\n<div>\n[[F]]\n</div>", []],
    ["$[[A]]$ costs $5 [[B]] and $10\n\n$$\n[[C]]\n$$", ["B"]],
    ["# [[A]]\n\n> [[B]]\n\n- [ ] [[C]]\n\n%%[[D]]%% <b>[[E]]</b>", ["A", "B", "C", "D", "E"]],
    ["| a | b |\n|---|---|\n| [[A\\|x]] | [[B]] |", ["A", "B"]],
    ['---\nup: "[[A]]"\nlist:\n  - "[[B|b]]"\n  - [[C]]\nsome: "see [[D]]"\n---\n[[E]]', ["property:A", "property:B", "E"]],
    ["[a](Some%20note.md#x) ![p](<my pic.png>) [web](https://x.example/a.md) [root](/a.md) [here](#x)\n\n[r]: ../Up.md", ["markdown:Some note.md", "markdown:my pic.png", "markdown:../Up.md"]],
  ])("%j", (text, expected) => { expect(targets(text)).toEqual(expected); });

  it("says exactly where the target stands", () => {
    const text = "x ![[ Some note #Head\\|label]] [t](<a b.md#c>)";
    expect(findLinks(text).map((l) => text.slice(l.from, l.to))).toEqual(["Some note", "a b.md"]);
  });
  it("reads headings, labels and the end of a link", () => {
    expect(readWiki(" A # B #C| d ")).toEqual({ target: "A", heading: "B #C", label: "d" });
    expect(wikiText(readWiki("A#x#y"))).toBe("A > x > y");
    expect(wikiText(readWiki("#Head"))).toBe("Head");
    expect([wikiEnd("[[A]] b", 0), wikiEnd("![[A]]", 0), wikiEnd("[[a[[b]]", 0), wikiEnd("[[a[[b]]", 3), wikiEnd("[[]]", 0), wikiEnd("[[a\n]]", 0)]).toEqual([5, 6, -1, 8, -1, -1]);
  });
});

describe("where wiki links lead", () => {
  const names = new Names(["A.md", "F/A.md", "F/G/A.md", "Fo/Under.md", "F/Dup.md", "H/Long/Dup.md", "att/img.png", "img.png.md", "Only/One/Deep.md", "v1.2.md", "Été.md", "Sp ace.md"], ["Empty"]);
  it.each<[string, string, string | null]>([
    ["Src.md", "A", "A.md"], ["Src.md", "a.MD", "A.md"], ["F/Src.md", "A", "A.md"], ["F/Src.md", "./A", "F/A.md"], ["F/G/Src.md", "../A", "F/A.md"],
    ["Src.md", "../../A", "A.md"], ["Src.md", "G/A", "F/G/A.md"], ["Src.md", "/G/A", null], ["Src.md", "/F/A", "F/A.md"],
    ["Src.md", "Dup", "F/Dup.md"], ["H/Src.md", "Dup", "H/Long/Dup.md"], ["F/Src.md", "nder", null], ["F/Src.md", "Under", "Fo/Under.md"],
    ["Src.md", "img.png", "att/img.png"], ["Src.md", "img", null], ["Src.md", "One/Deep", "Only/One/Deep.md"], ["Src.md", "v1.2", "v1.2.md"],
    ["Src.md", "e\u0301te\u0301", "Été.md"], ["Src.md", "A/", null], ["Src.md", "//A", null], ["Src.md", "F/../A", null], ["Src.md", "Sp%20ace", null],
    ["Src.md", "Empty", null], ["Src.md", "./G/A", "F/G/A.md"], ["F/Src.md", "./F/A", null], ["Src.md", "o/Under", "Fo/Under.md"], ["F/Src.md", "", "F/Src.md"],
  ])("from %s, [[%s]] leads to %s", (from, target, expected) => { expect(names.wiki(target, from)).toBe(expected); });

  it("writes the shortest link that leads back to the file", () => {
    expect(names.textFor("Only/One/Deep.md", "Src.md")).toBe("Deep");
    expect(names.textFor("F/A.md", "Src.md")).toBe("F/A");
    expect(names.textFor("att/img.png", "Src.md")).toBe("img.png");
    for (const path of names.files) expect(names.wiki(names.textFor(path, "F/Src.md")!, "F/Src.md")).toBe(path);
    expect(new Names(["C# notes.md"]).textFor("C# notes.md", "Src.md")).toBeNull();
  });
});
