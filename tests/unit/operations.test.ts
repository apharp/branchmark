import { describe, expect, it } from "vitest";
import { applyOperation, type Operation } from "../../src/server/edits/operations.ts";
import { findSection, outline } from "../../src/server/edits/sections.ts";
import { bytes } from "../helpers/vault.ts";

const text = (b: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(b);
const edit = (note: string, op: Operation) => text(applyOperation(bytes(note), op).bytes);
const code = (value: string) => expect.objectContaining({ code: value });
const find = (find_text: string, replacement: string, expected_matches = 1): Operation => ({ operation: "find_replace", find_text, replacement, expected_matches });
const section = (content: string, ...heading_path: string[]): Operation => ({ operation: "replace_section", heading_path, content, include_subsections: false });

const STORY = "---\ntitle: x\n# not a heading\n---\n# Story\n\nIntro.\n\n## Characters\n\nAll of them.\n\n### Ann\n\nAge: 32\n\n## Places\n\n```md\n## Not real\n```\n\nSea\n===\n\nBlue.\n";

describe("sections", () => {
  it("finds ATX and Setext headings, and ignores look-alikes", () => {
    const { sections, top } = outline(STORY);
    expect(sections.map((s) => s.path)).toEqual([["Story"], ["Story", "Characters"], ["Story", "Characters", "Ann"], ["Story", "Places"], ["Sea"]]);
    expect(STORY.slice(top)).toMatch(/^# Story/);
    const { start, end } = findSection(sections, ["Characters"]);
    expect(STORY.slice(start, end)).toBe("## Characters\n\nAll of them.\n\n### Ann\n\nAge: 32\n\n");
    expect(outline("> # Quote\n\n- # Item\n\n<div>\n# Html\n</div>\n\n   ## *Real* `one` ##  \nx").sections.map((s) => s.path)).toEqual([["Real one"]]);
  });

  it("needs one match, and lets a full path win", () => {
    const { sections } = outline("# A\n## Notes\n# B\n## Notes\n# Notes\n");
    expect(findSection(sections, ["Notes"]).level).toBe(1);
    expect(findSection(sections, ["B", "Notes"]).level).toBe(2);
    expect(() => findSection(sections, ["C"])).toThrow(code("NOT_FOUND"));
    expect(() => findSection(sections, [])).toThrow(code("NOT_FOUND"));
    expect(() => findSection(outline("# A\n## Notes\n# B\n## Notes\n").sections, ["Notes"])).toThrow(code("AMBIGUOUS_MATCH"));
  });
});

describe("find_replace", () => {
  it("changes only the match and keeps BOM and mixed line endings", () => {
    expect(edit("\uFEFFa\r\nAge: 32\nb\rc", find("Age: 32", "Age: 34"))).toBe("\uFEFFa\r\nAge: 34\nb\rc");
    expect(edit("a\r\nb\r\nc", find("a\nb", "x\ny\nz"))).toBe("x\r\ny\r\nz\r\nc");
    expect(edit("cost (a+b)?", find("(a+b)?", "$& $1"))).toBe("cost $& $1");
  });
  it("fails on missing, extra and empty matches", () => { // T06
    expect(() => edit("a", find("A", "b"))).toThrow(code("PRECONDITION_FAILED"));
    expect(() => edit("a a", find("a", "b"))).toThrow(code("AMBIGUOUS_MATCH"));
    expect(() => edit("a", find("", "b"))).toThrow(code("INVALID_INPUT"));
    expect(edit("a a", find("a", "b", 2))).toBe("b b");
    expect(() => applyOperation(Uint8Array.of(0xff, 0xfe, 0x41), find("A", "b"))).toThrow(code("UNSUPPORTED_ENCODING"));
  });
  it("shows whole changed lines", () => {
    const { diff, matches } = applyOperation(bytes("one\ntwo a\nthree a a\nfour\n"), find("a", "b\nc", 3));
    expect(matches).toBe(3);
    expect(diff).toBe("@@ -2,1 +2,2 @@\n-two a\n+two b\n+c\n@@ -3,1 +4,3 @@\n-three a a\n+three b\n+c b\n+c");
  });
});

describe("section edits", () => {
  it("replaces a section's body and nothing else", () => {
    expect(edit(STORY, section("Age: 34\n", "Characters", "Ann"))).toBe(STORY.replace("Age: 32", "Age: 34"));
    expect(edit("# A\r\nx\r\n# B\r\n", section("y\nz", "A"))).toBe("# A\r\n\r\ny\r\nz\r\n\r\n# B\r\n");
    expect(edit("# A\n# B\n", section("y", "A"))).toBe("# A\n\ny\n\n# B\n");
    expect(edit("# A", section("y", "A"))).toBe("# A\n\ny\n");
    expect(edit("# A\n\nold\n\n# B\n", section("", "A"))).toBe("# A\n\n\n\n# B\n");
  });
  it("refuses to drop subsections unless told to", () => { // T21
    expect(() => edit(STORY, section("New.", "Characters"))).toThrow(code("PRECONDITION_FAILED"));
    expect(edit(STORY, { ...section("New.", "Characters"), include_subsections: true } as Operation)).toBe(STORY.replace("All of them.\n\n### Ann\n\nAge: 32", "New."));
  });
  it("refuses content that would change other sections", () => {
    expect(() => edit(STORY, section("```\nopen", "Ann"))).toThrow(code("PRECONDITION_FAILED"));
    expect(() => edit(STORY, section("### Ann\n\nAge: 34", "Ann"))).toThrow(code("PRECONDITION_FAILED"));
    expect(edit(STORY, section("#### More\n\nx", "Ann"))).toContain("### Ann\n\n#### More\n\nx\n\n## Places");
  });
  it("inserts around a whole section", () => {
    const add = (operation: "insert_before_section" | "insert_after_section") => edit(STORY, { operation, heading_path: ["Characters"], content: "## New\n\nx" });
    expect(add("insert_before_section")).toBe(STORY.replace("## Characters", "## New\n\nx\n\n## Characters"));
    expect(add("insert_after_section")).toBe(STORY.replace("## Places", "## New\n\nx\n\n## Places"));
    expect(edit("# A\n\nx", { operation: "insert_after_section", heading_path: ["A"], content: "y" })).toBe("# A\n\nx\n\ny\n");
  });
  it("appends on a new line and prepends after frontmatter", () => {
    expect(edit("- a", { operation: "append", content: "- b" })).toBe("- a\n- b\n");
    expect(edit("- a\r\n", { operation: "append", content: "\n- b\n" })).toBe("- a\r\n\r\n- b\r\n");
    expect(edit("", { operation: "append", content: "x" })).toBe("x\n");
    expect(edit("\uFEFF---\na: 1\n---\n\n# T\n", { operation: "prepend", content: "x" })).toBe("\uFEFF---\na: 1\n---\n\nx\n\n# T\n");
    expect(edit("# T\n", { operation: "prepend", content: "x" })).toBe("x\n\n# T\n");
  });
});
