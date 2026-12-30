import { ChangeSet, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { applyChangeSet, type ChangeSetJson } from "../../src/server/edits/changeset.ts";
import { bytes } from "../helpers/vault.ts";

const text = (b: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(b);
const normal = (s: string) => s.replace(/\r\n?/g, "\n");
const edit = (source: string, changes: { from: number; to?: number; insert?: string }) => {
  const state = EditorState.create({ doc: source.replace(/^\uFEFF/, "") });
  return text(applyChangeSet(bytes(source), state.update({ changes }).changes.toJSON() as ChangeSetJson));
};

describe("browser edits on original bytes", () => {
  it("T19: keeps mixed line endings on untouched lines", () => {
    expect(edit("a\r\nb\nc\r\nd\r\n", { from: 2, to: 3, insert: "B" })).toBe("a\r\nB\nc\r\nd\r\n");
  });
  it("keeps a BOM and uses the note's own line ending for new lines", () => {
    expect(edit("\uFEFFa\r\nb\r\n", { from: 1, insert: "\nnew" })).toBe("\uFEFFa\r\nnew\r\nb\r\n");
  });
  it("rejects edits for a different version, and notes that are not UTF-8", () => {
    expect(() => applyChangeSet(bytes("abc"), [2])).toThrow(/does not match/);
    expect(() => applyChangeSet(bytes("abc"), [9])).toThrow(/does not match/);
    expect(() => applyChangeSet(bytes("abc"), [3, [0, "x\r\ny"]])).toThrow(/does not match/);
    expect(() => applyChangeSet(new Uint8Array([0xff, 0xfe, 0x41]), [1])).toThrow(/UTF-8/);
  });
  it("agrees with CodeMirror on 5,000 random edits", () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const parts = ["a", "é", "🙂", " ", "\n", "\r\n", "\r", "# h", "```"];
    const make = (n: number) => Array.from({ length: rand(n) }, () => parts[rand(parts.length)]).join("");
    for (let i = 0; i < 5000; i++) {
      const source = make(30);
      const doc = EditorState.create({ doc: source }).doc;
      let changes = ChangeSet.empty(doc.length);
      for (let k = 0; k <= rand(3); k++) {
        const from = rand(changes.newLength + 1);
        const to = from + rand(changes.newLength - from + 1);
        const insert = EditorState.create({ doc: make(5) }).doc;
        changes = changes.compose(ChangeSet.of({ from, to, insert }, changes.newLength));
      }
      const saved = text(applyChangeSet(bytes(source), changes.toJSON() as ChangeSetJson));
      // Splitting an emoji leaves half a character, which UTF-8 cannot store.
      expect(normal(saved)).toBe(changes.apply(doc).toString().toWellFormed());
    }
  });
});
