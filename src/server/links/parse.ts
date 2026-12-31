import { parse, postprocess, preprocess } from "micromark";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";
import { decodeString } from "micromark-util-decode-string";
import { readWiki, wikiSyntax } from "../../shared/wiki.ts";

/** A link in a note, as offsets into its text. */
export interface NoteLink {
  /** A "property" is a wiki link in the frontmatter. */
  kind: "wiki" | "property" | "markdown";
  /** Start of the link. */
  at: number;
  /** The part that names the file, which is all that changes when the file moves. */
  from: number;
  to: number;
  /** That part as a path: trimmed for wiki links, and decoded for Markdown ones. */
  path: string;
}

type Range = [from: number, to: number];
const EXTENSIONS = [gfm(), frontmatter(["yaml", "toml"]), wikiSyntax()];
const CODE = new Set(["codeText", "codeFenced", "codeIndented"]);

/** Finds the links of a note that lead to other files. Not those in code or formulas, to other sites, or to a place in the same note. */
export function findLinks(text: string): NoteLink[] {
  if (!/\[\[|\]\(|\]:/.test(text)) return []; // most of the time saved when many notes are read
  const links: NoteLink[] = [];
  const code: Range[] = [];
  const wiki = (kind: "wiki" | "property", at: number, start: number, end: number) => {
    const inner = text.slice(start, end);
    const { target } = readWiki(inner);
    if (!target) return;
    const from = start + inner.length - inner.trimStart().length;
    links.push({ kind, at, from, to: from + target.length, path: target });
  };
  for (const [phase, token] of postprocess(parse({ extensions: EXTENSIONS }).document().write(preprocess()(text, undefined, true)))) {
    if (phase !== "enter") continue;
    const [start, end] = [token.start.offset, token.end.offset];
    if (CODE.has(token.type)) code.push([start, end]);
    else if ((token.type as string) === "yaml") {
      // Only a whole quoted value is a link, as in Obsidian.
      for (const m of text.slice(start, end).matchAll(/(?<=^[^#\n]*?[\s,[])(["'])\[\[((?:(?!\[\[|\]\]|["'\\])[^\r\n])+)\]\]\1(?=[ \t]*(?:[\r\n,\]#]|$))/gm)) wiki("property", start + m.index + 1, start + m.index + 3, start + m.index + 3 + m[2]!.length);
    } else if (token.type === "wikiLink") wiki("wiki", start, start + (text[start] === "!" ? 3 : 2), end - 2);
    else if (token.type === "resourceDestinationString" || token.type === "definitionDestinationString") {
      const raw = text.slice(start, end);
      const path = /^[^?#]*/.exec(raw)![0];
      if (path && !/^([a-z][a-z0-9+.-]*:|\/)/i.test(raw)) links.push({ kind: "markdown", at: start, from: start, to: start + path.length, path: decoded(decodeString(path)) });
    }
  }
  const formulas = links.some((l) => l.kind === "wiki") && text.includes("$") ? findFormulas(text, code) : [];
  return links.filter((l) => l.kind !== "wiki" || !formulas.some(([from, to]) => from <= l.at && l.at < to)).sort((a, b) => a.from - b.from);
}

const decoded = (path: string) => { try { return decodeURIComponent(path); } catch { return path; } };

/** `$$…$$`, and `$…$` within a line. Prices such as $5 and $10 are not formulas. */
function findFormulas(text: string, code: Range[]): Range[] {
  let plain = "";
  let at = 0;
  for (const [from, to] of code) { if (from < at) continue; plain += text.slice(at, from) + text.slice(from, to).replace(/[^\n]/g, " "); at = to; }
  plain += text.slice(at);
  return [...plain.matchAll(/\$\$[^]*?\$\$|(?<![\\$])\$(?![\s$])[^$\n]*(?<![\s\\])\$(?!\d)/g)].map((m) => [m.index, m.index + m[0].length]);
}
