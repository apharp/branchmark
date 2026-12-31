import { VaultError } from "../errors.ts";

/**
 * CodeMirror's ChangeSet JSON: a number keeps that many characters; an array
 * [deleted, ...insertedLines] replaces them. Offsets count every line break
 * as one character, because CodeMirror normalises CRLF and CR to LF on load.
 */
export type ChangeSetJson = (number | [number, ...string[]])[];

const BOM = "\uFEFF";

export function decodeNote(bytes: Uint8Array): { bom: boolean; text: string } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new VaultError("UNSUPPORTED_ENCODING", "The note is not valid UTF-8 and is read-only.");
  }
  const bom = text.startsWith(BOM);
  return { bom, text: bom ? text.slice(1) : text };
}

/** Most common line ending; ties and single-line notes use LF. */
export function dominantEol(text: string): "\n" | "\r\n" | "\r" {
  const count = { "\n": 0, "\r\n": 0, "\r": 0 };
  for (const [eol] of text.matchAll(/\r\n|\r|\n/g)) count[eol as "\n"]++;
  if (count["\r\n"] > count["\n"] && count["\r\n"] >= count["\r"]) return "\r\n";
  return count["\r"] > count["\n"] ? "\r" : "\n";
}

/** Applies a browser edit to the original bytes. Everything not edited stays byte-for-byte identical. */
export function applyChangeSet(original: Uint8Array, changes: ChangeSetJson): Uint8Array {
  const { bom, text } = decodeNote(original);
  const eol = dominantEol(text);
  let at = 0;
  const out: string[] = [];

  const advance = (units: number): string => {
    if (!Number.isSafeInteger(units) || units < 0) throw invalid();
    const start = at;
    for (let n = 0; n < units; n++) {
      if (at >= text.length) throw invalid();
      at += text[at] === "\r" && text[at + 1] === "\n" ? 2 : 1;
    }
    return text.slice(start, at);
  };
  const push = (part: string) => {
    if (!part) return;
    // A lone CR meeting an LF would fuse two line breaks into one.
    if (part.startsWith("\n")) for (let i = out.length - 1; i >= 0; i--) {
      const last = out[i]!;
      let end = last.length;
      while (end > 0 && last[end - 1] === "\r") end--;
      if (end < last.length) out[i] = last.slice(0, end) + "\n".repeat(last.length - end);
      if (end > 0) break;
    }
    out.push(part);
  };

  for (const section of changes) {
    if (typeof section === "number") push(advance(section));
    else {
      const [deleted, ...lines] = section;
      advance(deleted);
      if (lines.some((line) => /[\r\n]/.test(line))) throw invalid();
      push(lines.join(eol));
    }
  }
  if (at !== text.length) throw invalid();
  return new TextEncoder().encode((bom ? BOM : "") + out.join(""));
}

const invalid = () => new VaultError("PRECONDITION_FAILED", "The edit does not match this version of the note.");
