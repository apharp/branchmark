import { VaultError } from "../errors.ts";
import { decodeNote, dominantEol } from "./changeset.ts";
import { findSection, outline, type Section } from "./sections.ts";

export type Operation =
  | { operation: "find_replace"; find_text: string; replacement: string; expected_matches: number }
  | { operation: "replace_section"; heading_path: string[]; content: string; include_subsections: boolean }
  | { operation: "insert_before_section"; heading_path: string[]; content: string }
  | { operation: "insert_after_section"; heading_path: string[]; content: string }
  | { operation: "append"; content: string }
  | { operation: "prepend"; content: string };

/** Replaces the text between two offsets. */
interface Splice { from: number; to: number; insert: string }
export interface Edited { bytes: Uint8Array; diff: string; matches?: number }

const BREAK = /\r\n|\r|\n/;
const failed = (message: string, details = {}) => new VaultError("PRECONDITION_FAILED", message, details);

/** Applies one targeted edit. Everything outside it stays byte-for-byte identical. New lines get the note's usual line ending. */
export function applyOperation(original: Uint8Array, op: Operation): Edited {
  const { bom, text } = decodeNote(original);
  const eol = dominantEol(text);
  const splices = op.operation === "find_replace" ? findReplace(text, op, eol) : [structural(text, op, eol)];
  let out = "";
  let at = 0;
  for (const { from, to, insert } of splices) {
    out += text.slice(at, from) + insert;
    at = to;
  }
  out += text.slice(at);
  if (op.operation !== "find_replace") assertOthersKept(text, out, splices[0]!);
  return { bytes: new TextEncoder().encode((bom ? "\uFEFF" : "") + out), diff: diff(text, splices),
    ...(op.operation === "find_replace" && { matches: splices.length }) };
}

function findReplace(text: string, op: Operation & { operation: "find_replace" }, eol: string): Splice[] {
  if (!op.find_text) throw new VaultError("INVALID_INPUT", "find_text cannot be empty.");
  // Literal, except that any line break matches any other: clients often send LF for a CRLF note.
  const pattern = new RegExp(op.find_text.split(BREAK).map((part) => RegExp.escape(part)).join("(?:\\r\\n|\\r|\\n)"), "gu");
  const insert = op.replacement.split(BREAK).join(eol);
  const splices = [...text.matchAll(pattern)].map((m) => ({ from: m.index, to: m.index + m[0].length, insert }));
  if (splices.length === op.expected_matches) return splices;
  if (!splices.length) throw failed("find_text was not found. It must match exactly, including capitals and spaces.", { matches: 0 });
  throw new VaultError("AMBIGUOUS_MATCH", `find_text was found ${splices.length} times, not ${op.expected_matches}. Include more surrounding text.`, { matches: splices.length });
}

function structural(text: string, op: Exclude<Operation, { operation: "find_replace" }>, eol: string): Splice {
  const { sections, top } = outline(text);
  if (op.operation === "append") {
    // On a new line but without a blank one, so a list can be continued. Content may start with its own blank line.
    const content = op.content.split(BREAK).join(eol);
    const insert = content && (/[^\r\n]$/.test(text) ? eol : "") + content + (content.endsWith(eol) ? "" : eol);
    return { from: text.length, to: text.length, insert };
  }
  if (op.operation === "prepend") return block(text, top, top, op.content, eol);
  const section = findSection(sections, op.heading_path);
  if (op.operation === "insert_before_section") return block(text, section.start, section.start, op.content, eol);
  if (op.operation === "insert_after_section") return block(text, section.end, section.end, op.content, eol);

  const { level, body, own, end } = section;
  if (own < end && !op.include_subsections)
    throw failed("This section has subsections, which would be lost. Edit those directly, use find_replace, or set include_subsections to replace them too.",
      { candidates: sections.filter((s) => s.start > section.start && s.start < end).slice(0, 20).map((s) => s.path) });
  if (outline(op.content).sections.some((s) => s.level <= level))
    throw failed("The content has a heading at this section's level or above. Leave out the section's own heading, which is kept.");
  // Blank lines around the old body stay as they are.
  const old = text.slice(body, end);
  if (!old.trim()) return block(text, body, body, op.content, eol);
  const space = old.slice(0, old.length - old.trimStart().length);
  return block(text, body + Math.max(space.lastIndexOf("\n"), space.lastIndexOf("\r")) + 1, body + old.trimEnd().length, op.content, eol);
}

/** Replaces a range with whole lines, set apart by a blank line on each side. */
function block(text: string, from: number, to: number, content: string, eol: string): Splice {
  const lines = content.split(BREAK);
  while (lines.length && !lines[0]!.trim()) lines.shift();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  if (!lines.length) return { from, to, insert: "" };
  const [before, after] = [text.slice(0, from), text.slice(to)];
  const breaks = (space: string) => space.match(/\r\n|\r|\n/g)?.length ?? 0;
  const breaksBefore = breaks(before.slice(before.trimEnd().length));
  const breaksAfter = breaks(after.slice(0, after.length - after.trimStart().length));
  const lead = before.trim() ? Math.max(0, 2 - breaksBefore) : 0;
  const trail = Math.max(0, (after.trim() ? 2 : 1) - breaksAfter);
  return { from, to, insert: eol.repeat(lead) + lines.join(eol) + eol.repeat(trail) };
}

/** Refuses content that would swallow or change headings outside the edit, such as an unclosed code block. */
function assertOthersKept(before: string, after: string, { from, to }: Splice) {
  const name = (s: Section) => JSON.stringify([s.level, s.path.at(-1)]);
  const old = outline(before).sections;
  const now = outline(after).sections.map(name);
  const head = old.filter((s) => s.start < from).map(name);
  const tail = old.filter((s) => s.start >= to).map(name);
  if (now.length < head.length + tail.length || head.some((h, i) => now[i] !== h) || tail.some((t, i) => now[now.length - tail.length + i] !== t))
    throw failed("This content would change other sections of the note. Check for a code block that is not closed.");
}

/** Whole changed lines, in unified diff style without context. */
function diff(text: string, splices: Splice[]): string {
  const breaks = [...text.matchAll(/\r\n|\r|\n/g)].map((m) => m.index + m[0].length);
  const starts = [0, ...breaks];
  const lineOf = (at: number) => { // index of the line holding this offset
    let [low, high] = [0, starts.length - 1];
    while (low < high) { const mid = (low + high + 1) >> 1; if (starts[mid]! <= at) low = mid; else high = mid - 1; }
    return low;
  };
  const hunks: { first: number; last: number; parts: Splice[] }[] = [];
  for (const splice of splices) {
    const [first, last] = [lineOf(splice.from), lineOf(splice.to)];
    const open = hunks.at(-1);
    if (open && first <= open.last) { open.last = Math.max(open.last, last); open.parts.push(splice); }
    else hunks.push({ first, last, parts: [splice] });
  }
  const split = (s: string) => { const lines = s.split(BREAK); if (lines.at(-1) === "") lines.pop(); return lines; };
  let shift = 0;
  return hunks.map(({ first, last, parts }) => {
    const [from, to] = [starts[first]!, starts[last + 1] ?? text.length];
    let [now, at] = ["", from];
    for (const p of parts) { now += text.slice(at, p.from) + p.insert; at = p.to; }
    const [old, fresh] = [split(text.slice(from, to)), split(now + text.slice(at, to))];
    let head = 0;
    while (head < old.length && head < fresh.length && old[head] === fresh[head]) head++;
    let tail = 0;
    while (tail < old.length - head && tail < fresh.length - head && old.at(-1 - tail) === fresh.at(-1 - tail)) tail++;
    const [gone, added] = [old.slice(head, old.length - tail), fresh.slice(head, fresh.length - tail)];
    if (!gone.length && !added.length) return "";
    const line = first + head + 1;
    const hunk = `@@ -${gone.length ? line : line - 1},${gone.length} +${added.length ? line + shift : line + shift - 1},${added.length} @@\n${[...gone.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n")}`;
    shift += added.length - gone.length;
    return hunk;
  }).filter(Boolean).join("\n");
}
