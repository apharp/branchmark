import type { Heading as HeadingNode } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { toString } from "mdast-util-to-string";
import { frontmatter } from "micromark-extension-frontmatter";
import { VaultError } from "../errors.ts";

/** One heading and what belongs to it, as offsets into the note's text. */
export interface Section {
  level: number;
  /** The heading's text and those of the headings above it, outermost first. */
  path: string[];
  /** Start of the heading's line. */
  start: number;
  /** Start of the line after the heading. */
  body: number;
  /** Start of the next heading of any level, or the end of the note. */
  own: number;
  /** End of the section with its subsections. */
  end: number;
}

const FRONTMATTER = ["yaml", "toml"] as const;

const nextLine = (text: string, at: number) => {
  const found = /\r\n|\r|\n/g;
  found.lastIndex = at;
  return found.exec(text) ? found.lastIndex : text.length;
};
const lineStart = (text: string, at: number) => {
  while (at > 0 && text[at - 1] !== "\n" && text[at - 1] !== "\r") at--;
  return at;
};

/** Finds real headings only: not lines that look like one in code, HTML, frontmatter, quotes or lists. */
export function outline(text: string): { sections: Section[]; /** Where the text after any frontmatter starts. */ top: number } {
  const { children } = fromMarkdown(text, { extensions: [frontmatter([...FRONTMATTER])], mdastExtensions: [frontmatterFromMarkdown([...FRONTMATTER])] });
  const first = children[0] as { type: string; position?: { end: { offset?: number } } } | undefined;
  const top = first && (FRONTMATTER as readonly string[]).includes(first.type) ? nextLine(text, first.position!.end.offset!) : 0;
  const sections: Section[] = [];
  const above: Section[] = [];
  for (const node of children.filter((c): c is HeadingNode => c.type === "heading")) {
    const start = lineStart(text, node.position!.start.offset!);
    while (above.length && above.at(-1)!.level >= node.depth) above.pop()!.end = start;
    if (sections.length) sections.at(-1)!.own = start;
    const section: Section = { level: node.depth, path: [...(above.at(-1)?.path ?? []), toString(node).trim()], start,
      body: nextLine(text, node.position!.end.offset!), own: text.length, end: text.length };
    sections.push(section);
    above.push(section);
  }
  return { sections, top };
}

/** A full path from the outermost heading wins. Otherwise the path may leave out headings above it, if only one section fits. */
export function findSection(sections: Section[], path: string[]): Section {
  const same = (a: string[]) => a.length === path.length && a.every((name, i) => name === path[i]!.trim());
  const full = sections.filter((s) => same(s.path));
  const found = full.length ? full : sections.filter((s) => same(s.path.slice(-path.length)));
  if (!path.length || !found.length) throw new VaultError("NOT_FOUND", "There is no section with that heading path. Read the note to see its headings.");
  if (found.length > 1)
    throw new VaultError("AMBIGUOUS_MATCH", "More than one section has that heading path. Add the headings above it, or use find_replace.", { candidates: found.slice(0, 20).map((s) => s.path) });
  return found[0]!;
}
