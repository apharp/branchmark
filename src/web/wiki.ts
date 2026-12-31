import { tagSyntax } from "../shared/tags.ts";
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
interface TagNode { type: "hashTag"; value: string; data: object }
/** Turns the tags that `tagSyntax` finds into parts of the page. */
const tagsFromMarkdown = () => ({
  enter: { hashTag(this: any, token: any) { const value: string = this.sliceSerialize(token); this.enter({ type: "hashTag", value, data: { hName: "hash-tag", hProperties: { tag: value.slice(1) }, hChildren: [{ type: "text", value }] } } satisfies TagNode, token); } },
  exit: { hashTag(this: any, token: any) { this.exit(token); } },
});
export function remarkWiki(this: any) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(wikiSyntax(), tagSyntax());
  (data.fromMarkdownExtensions ??= []).push(wikiFromMarkdown(), tagsFromMarkdown());
}
