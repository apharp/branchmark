import { readWiki, wikiSyntax, wikiText } from "../shared/wiki.ts";

interface WikiNode { type: "wikiLink"; value: string; data: object }
/** Turns the links that `wikiSyntax` finds into parts of the page. */
export const wikiFromMarkdown = () => ({
  enter: {
    wikiLink(this: any, token: any) {
      const raw: string = this.sliceSerialize(token);
      const embed = raw.startsWith("!");
      const inner = raw.slice(embed ? 3 : 2, -2);
      const value = wikiText(readWiki(inner));
      this.enter({ type: "wikiLink", value, data: { hName: "wiki-link", hProperties: { inner, embed }, hChildren: [{ type: "text", value }] } } satisfies WikiNode, token);
    },
  },
  exit: { wikiLink(this: any, token: any) { this.exit(token); } },
});
export function remarkWiki(this: any) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(wikiSyntax());
  (data.fromMarkdownExtensions ??= []).push(wikiFromMarkdown());
}
