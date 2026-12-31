import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { toString } from "mdast-util-to-string";
import { frontmatter } from "micromark-extension-frontmatter";
import type { Nodes } from "mdast";

export interface Heading { text: string; level: number; /** Counted from 1. */ line: number }

/** Every heading, in the order the reading view shows them. */
export function headings(text: string): Heading[] {
  const found: Heading[] = [];
  const visit = (node: Nodes) => {
    if (node.type === "heading") found.push({ text: toString(node), level: node.depth, line: node.position!.start.line });
    else if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(fromMarkdown(text, { extensions: [frontmatter(["yaml"])], mdastExtensions: [frontmatterFromMarkdown(["yaml"])] }));
  return found;
}
