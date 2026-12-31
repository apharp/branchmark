import { describe, expect, it } from "vitest";
import { linkTo, relativeLink } from "../../src/web/files.ts";
import { headings, namedBy, placeOf } from "../../src/web/headings.ts";
import { destination, halves } from "../../src/web/paths.ts";

describe("links that the app writes", () => {
  it("lead back to the same file, whatever its name", () => {
    const names = ["map.png", "a b.png", "100% (1) [x] #2?.png", "été 🙂.png", "it's_*here*.png", "a&b=c+d.png"];
    for (const from of ["Note.md", "Projects/Note.md", "Projects/Deep/Note.md", "_attachments/Note.md"])
      for (const name of names) {
        const link = relativeLink(from, `_attachments/${name}`);
        expect(link).not.toMatch(/[\s()<>[\]*]/);
        const url = destination("v", from, link)!.url;
        const path = url.includes("?") ? new URLSearchParams(url.split("?")[1]).get("path") : null;
        expect(path ?? decodeURIComponent(url), `${from} ${name}`).toContain(`_attachments/${name}`);
      }
  });
  it("show pictures, and name other files", () => {
    expect(linkTo("A/Note.md", "_attachments/my map.png", "my map.png")).toBe("![my map](../_attachments/my%20map.png)");
    expect(linkTo("Note.md", "_attachments/a.pdf", "a.pdf")).toBe("[a.pdf](_attachments/a.pdf)");
  });
  it("are refused when they leave the vault or could run something", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "../../../out.md", "/etc/passwd", "//evil.example/x"]) expect(destination("v", "A/Note.md", href), href).toBeNull();
    // Written oddly, they are only names of things in the vault.
    for (const href of [" JavaScript:alert(1)", "java\nscript:alert(1)", "\u0001javascript:x"]) expect(destination("v", "A/Note.md", href)!.url, href).toMatch(/^\/v\/v\/A\//);
  });
});

it("headings are found the way GitHub names them", () => {
  const text = "---\ntitle: x\n---\n# One\n\n## Two words!\n\n## Two words!\n\n```\n# not one\n```\n";
  const found = headings(text);
  expect(found.map((h) => h.slug)).toEqual(["one", "two-words", "two-words-1"]);
  expect(found.map((h) => h.line)).toEqual([4, 6, 8]);
  expect(namedBy("%C3%89t%C3%A9")).toBe("été");
  expect(namedBy("100%")).toBe("100%");
});

describe("places that links name", () => {
  const text = "# Top\n\n## What's new?\n\n### Notes\n\n## Old\n\n### Notes\n\nA line ^my-block\n\n# [[A|Shown]]\n";
  it.each<[string, number | undefined]>([["whats-new", 3], ["What's%20new%3F", 3], ["what s NEW", 3], ["Notes", 5], ["notes-1", 9], ["Old#Notes", 9], ["Top#Notes", 5], ["Old#Top", undefined], ["^my-block", 11], ["^block", undefined], ["Shown", 13], ["", undefined]])(
    "%s", (hash, line) => { expect(placeOf(text, hash)?.line).toBe(line); });
});

it("long names keep their ending apart", () => {
  expect(halves("The Sacred Divide – Outline V4")).toEqual(["The Sacred Divide – Ou", "tline V4"]);
  expect(halves("Short name")).toEqual(["Short name", ""]);
  expect(halves("A family of names 👩‍👩‍👧 e\u0301te\u0301 V2")).toEqual(["A family of names ", "👩‍👩‍👧 e\u0301te\u0301 V2"]); // whole letters, however they are written
});
