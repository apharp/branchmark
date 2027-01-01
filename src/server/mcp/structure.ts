import { outlineBounded } from "../edits/bounded.ts";
import type { LinkLine } from "../links/index.ts";
import { readText } from "../notes.ts";
import type { ReadableVault } from "../vault/vaults.ts";
import { VaultError } from "../errors.ts";

/** The longest heading path read_note and edit_note accept, for each heading in it. */
const MAX_HEADING = 1_000;
/** The most one outline answer holds, in characters. */
const MAX_OUTLINE = 40_000;
/** The most lines shown for one linked note. */
const MAX_LINES = 3;

/** Where each line starts. */
export function linesOf(text: string) {
  const starts = [0];
  for (const m of text.matchAll(/\r\n|\r|\n/g)) if (m.index + m[0].length < text.length) starts.push(m.index + m[0].length);
  return starts;
}

interface Page { path: string; limit: number; cursor?: string | undefined }
const beyond = () => new VaultError("INVALID_INPUT", "The cursor no longer matches. Ask again without it.");

/** A note's headings with the place and length of each section, but none of its text. The cursor is how many were already returned. */
export async function noteOutline(vault: Pick<ReadableVault, "read">, { path, limit, cursor }: Page) {
  const { text, revision } = await readText(vault, path);
  const { sections } = await outlineBounded(text);
  const starts = linesOf(text);
  const lineAt = (at: number) => starts.findLastIndex((s) => s <= at) + 1;
  const offset = Number(cursor ?? 0);
  if (offset && offset >= sections.length) throw beyond();
  const headings: object[] = [];
  let size = 0;
  for (const s of sections.slice(offset, offset + limit)) {
    const long = s.path.some((name) => name.length > MAX_HEADING);
    const heading = { heading_path: long ? s.path.map((name) => (name.length > 200 ? `${name.slice(0, 200)}…` : name)) : s.path, ...(long && { heading_cut: true }),
      level: s.level, start_line: lineAt(s.start), end_line: lineAt(s.end - 1), characters: s.end - s.start, ...(s.own < s.end && { characters_without_subsections: s.own - s.start }) };
    size += JSON.stringify(heading).length;
    if (headings.length && size > MAX_OUTLINE) break;
    headings.push(heading);
  }
  const next = offset + headings.length;
  return { path, revision, total_lines: text ? starts.length : 0, total_characters: text.length, total_headings: sections.length, headings,
    ...(next < sections.length && { next_cursor: String(next) }) };
}

const shown = (lines: LinkLine[]) => ({ lines: lines.slice(0, MAX_LINES), ...(lines.length > MAX_LINES && { more_lines: true }) });

/** What a note links to, and which notes link to it. The cursor is how many of each were already returned. */
export async function noteLinks(vault: Pick<ReadableVault, "read" | "links">, { path, limit, cursor }: Page) {
  const { revision } = await vault.read(path);
  const offset = Number(cursor ?? 0);
  const outgoing = await vault.links.outgoing(path, limit, offset);
  const incoming = await vault.links.backlinks(path, limit, offset);
  return { path, revision,
    outgoing: (outgoing.links ?? []).map(({ path, written, lines }) => ({ path, ...(path === null && { written }), ...shown(lines) })),
    ...(!outgoing.links && { outgoing_unknown: true }),
    incoming: incoming.notes.map(({ path, lines }) => ({ path, ...shown(lines) })),
    ...((outgoing.more || incoming.more) && { next_cursor: String(offset + limit) }) };
}
