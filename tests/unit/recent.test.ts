import { describe, expect, it } from "vitest";
import type { RecentEntry } from "../../src/web/api.ts";


import { changesOf } from "../../src/shared/changes.ts";
let n = 0;
const entry = (operation: RecentEntry["operation"], path: string, more: Partial<RecentEntry> = {}): RecentEntry => ({ commit: String(++n), previous: "p", time: new Date(2026, 0, 1, 12, 60 - n).toISOString(), author: "a", source: "web", userId: "u",
  operation, from: null, to: null, request: String(n), reason: null, files: [{ change: "edited", path, from: null }], others: 0, ...more });
const shape = (entries: RecentEntry[]) => changesOf(entries).map((c) => [c.newest.operation, c.newest.files[0]!.path, c.saves, c.links.length]);

describe("recent changes as people see them", () => {
  it("joins saves of one note, also with other notes between them", () => {
    expect(shape([entry("edited", "A"), entry("edited", "B"), entry("edited", "A"), entry("edited", "A", { source: "mcp" }), entry("edited", "A")]))
      .toEqual([["edited", "A", 2, 0], ["edited", "B", 1, 0], ["edited", "A", 1, 0], ["edited", "A", 1, 0]]);
  });
  it("joins a move with its links, and nothing across a move", () => {
    expect(shape([entry("edited", "A"), entry("links", "A", { request: "m" }), entry("moved", "C", { request: "m" }), entry("edited", "A"), entry("links", "B"), entry("moved", "D")]))
      .toEqual([["edited", "A", 1, 0], ["moved", "C", 1, 1], ["edited", "A", 1, 0], ["links", "B", 1, 0], ["moved", "D", 1, 0]]);
  });
  it("keeps a save that says why apart from the others", () => {
    expect(shape([entry("edited", "A"), entry("edited", "A", { reason: "why" }), entry("edited", "A"), entry("edited", "A")]))
      .toEqual([["edited", "A", 1, 0], ["edited", "A", 1, 0], ["edited", "A", 2, 0]]);
  });
});
