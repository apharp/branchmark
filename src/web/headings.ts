import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { toString } from "mdast-util-to-string";
import { frontmatter } from "micromark-extension-frontmatter";
import type { Nodes } from "mdast";
import { wikiSyntax } from "../shared/wiki.ts";
import { wikiFromMarkdown } from "./wiki.ts";

export interface Heading { text: string; level: number; /** Counted from 1. */ line: number; /** What a link such as `Note.md#some-heading` calls it. */ slug: string }

/** Names headings for links. Repeated ones get a number, so use one of these for each note. */
export function slugger() {
  const used = new Map<string, number>();
  return (text: string) => {
    const slug = text.toLowerCase().trim().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replaceAll(" ", "-");
    const n = used.get(slug) ?? 0;
    used.set(slug, n + 1);
    return `${slug}${n ? `-${n}` : ""}`;
  };
}
/** The heading a link's ending refers to. */
export function namedBy(hash: string) {
  let name = hash;
  try { name = decodeURIComponent(hash); } catch { /* as written */ }
  return name.toLowerCase();
}

/** Every heading, in the order the reading view shows them. */
export function headings(text: string): Heading[] {
  const found: Heading[] = [];
  const slug = slugger();
  const visit = (node: Nodes) => {
    if (node.type === "heading") { const text = toString(node); found.push({ text, level: node.depth, line: node.position!.start.line, slug: slug(text) }); }
    else if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(fromMarkdown(text, { extensions: [frontmatter(["yaml"]), wikiSyntax()], mdastExtensions: [frontmatterFromMarkdown(["yaml"]), wikiFromMarkdown()] }));
  return found;
}

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/**
 * The place in a note that a link's ending names: a heading's slug, or as Obsidian writes them, a heading's text,
 * headings inside each other as `A#B`, or `^name` for the block marked so. The index counts headings.
 */
export function placeOf(text: string, hash: string): { line: number; heading: number | null } | null {
  const name = namedBy(hash);
  if (!name) return null;
  const all = headings(text);
  const at = all.findIndex((h) => h.slug === name);
  if (at >= 0) return { line: all[at]!.line, heading: at };
  if (name.startsWith("^")) {
    const line = text.split(/\r\n|\r|\n/).findIndex((l) => l.toLowerCase().trimEnd().endsWith(name) && /^(.*\s)?$/.test(l.trimEnd().slice(0, -name.length)));
    return line < 0 ? null : { line: line + 1, heading: null };
  }
  let from = 0;
  let level = 0;
  let found = -1;
  for (const part of name.split("#").map(words).filter(Boolean)) {
    found = all.findIndex((h, i) => i >= from && h.level > level && words(h.text) === part);
    if (found < 0) return null;
    [from, level] = [found + 1, all[found]!.level];
  }
  return found < 0 ? null : { line: all[found]!.line, heading: found };
}
