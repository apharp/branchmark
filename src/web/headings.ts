import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { toString } from "mdast-util-to-string";
import { frontmatter } from "micromark-extension-frontmatter";
import type { Nodes } from "mdast";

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
  visit(fromMarkdown(text, { extensions: [frontmatter(["yaml"])], mdastExtensions: [frontmatterFromMarkdown(["yaml"])] }));
  return found;
}
