import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyBounded, outlineBounded } from "../../src/server/edits/bounded.ts";
import { applyChangeSet } from "../../src/server/edits/changeset.ts";
import { LinkIndex } from "../../src/server/links/index.ts";
import { bytes } from "../helpers/vault.ts";

const timed = async (work: () => unknown) => { const from = performance.now(); await work(); return performance.now() - from; };

describe("text made to be slow", () => {
  it("gives up on a note that takes too long to parse, stays responsive and works afterwards", async () => {
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    await expect(outlineBounded("a**b".repeat(250_000), 1_000)).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(20);
    expect((await outlineBounded("# One\n")).sections.map((s) => s.path)).toEqual([["One"]]);
    const edit = { operation: "find_replace", find_text: "x", replacement: "y", expected_matches: 1 } as const;
    expect(Buffer.from((await applyBounded(bytes("a x\r\n"), edit)).bytes).toString()).toBe("a y\r\n");
    await expect(applyBounded(bytes("x x"), edit)).rejects.toMatchObject({ code: "AMBIGUOUS_MATCH", details: { matches: 2 } });
  });
  it("gives up on looking for links in one note, and still finds the others", async () => {
    const root = mkdtempSync(join(tmpdir(), "branchmark-"));
    writeFileSync(join(root, "Slow.md"), `${"](< ".repeat(400_000)}[a](<Other note.md>)`);
    writeFileSync(join(root, "Other note.md"), "x");
    writeFileSync(join(root, "Index.md"), "[a](<Other note.md>)");
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    const links = new LinkIndex(root);
    expect(await links.affected("Other note.md", null)).toEqual(["Index.md"]); // the rest still works
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(100);
    expect((await links.broken()).unread).toEqual(["Slow.md"]);
    links.changed();
    expect(await timed(() => links.refresh())).toBeLessThan(500); // not tried again until it changes
  });
  it("applies a replacement on every line of a large note quickly", async () => {
    const lines = 40_000;
    const original = bytes("some words here\n".repeat(lines));
    const changes = [15, ...Array.from({ length: lines - 1 }, () => [[0, "!"] as [number, string], 16]).flat(), [0, "!"] as [number, string], 1];
    expect(await timed(() => expect(Buffer.from(applyChangeSet(original, changes)).toString()).toBe("some words here!\n".repeat(lines)))).toBeLessThan(2_000);
  });
});
