import { parse, postprocess, preprocess } from "micromark";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";
import { decodeString } from "micromark-util-decode-string";
import { parse as parseYaml } from "yaml";
import { cleanTag, tagSyntax } from "../../shared/tags.ts";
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
const EXTENSIONS = [gfm(), frontmatter(["yaml", "toml"]), wikiSyntax(), tagSyntax()];
const CODE = new Set(["codeText", "codeFenced", "codeIndented"]);

/** What a note's text connects it to. Tags are as written, without `#`. */
export interface Connections { links: NoteLink[]; tags: string[] }

/** Longer ones are not tags anyone made on purpose, and listing every part of them would take long. */
const MAX_TAG = 200;
/** Longer properties are not read for tags, because parsing them takes long. */
const MAX_YAML = 100_000;
const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
/** The tags in a note's properties, as a list or as words with spaces or commas between them. */
export function propertyTags(text: string): string[] {
  const yaml = FRONTMATTER.exec(text)?.[1];
  if (!yaml || yaml.length > MAX_YAML || !/^tags?[ \t]*:/im.test(yaml)) return [];
  try {
    const { tags, tag } = (parseYaml(yaml, { logLevel: "silent" }) ?? {}) as { tags?: unknown; tag?: unknown };
    return [tags, tag].flat().filter((t) => typeof t === "string" || typeof t === "number").flatMap((t) => String(t).split(/[\s,]+/)).map(cleanTag).filter((t) => t && t.length <= MAX_TAG);
  } catch { return []; }
}

/** Finds the links of a note that lead to other files, and its tags. Not those in code or formulas, to other sites, or to a place in the same note. */
export function findConnections(text: string): Connections {
  const tags = propertyTags(text);
  if (!/\[\[|\]\(|\]:|(?:^|\s)#[^\s#]/.test(text)) return { links: [], tags }; // most of the time saved when many notes are read
  const links: NoteLink[] = [];
  const inline: { at: number; tag: string }[] = [];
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
    else if (token.type === "hashTag" && end - start <= MAX_TAG) inline.push({ at: start, tag: cleanTag(text.slice(start, end)) });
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
  const formulas = (inline.length || links.some((l) => l.kind === "wiki")) && text.includes("$") ? findFormulas(text, code) : [];
  const plain = ({ at }: { at: number }) => !formulas.some(([from, to]) => from <= at && at < to);
  return { links: links.filter((l) => l.kind !== "wiki" || plain(l)).sort((a, b) => a.from - b.from), tags: [...new Set([...tags, ...inline.filter(plain).map((t) => t.tag)])] };
}
export const findLinks = (text: string) => findConnections(text).links;

const decoded = (path: string) => { try { return decodeURIComponent(path); } catch { return path; } };

/** `$$…$$`, and `$…$` within a line. Prices such as $5 and $10 are not formulas. */
function findFormulas(text: string, code: Range[]): Range[] {
  let plain = "";
  let at = 0;
  for (const [from, to] of code) { if (from < at) continue; plain += text.slice(at, from) + text.slice(from, to).replace(/[^\n]/g, " "); at = to; }
  plain += text.slice(at);
  return [...plain.matchAll(/\$\$[^]*?\$\$|(?<![\\$])\$(?![\s$])[^$\n]*(?<![\s\\])\$(?!\d)/g)].map((m) => [m.index, m.index + m[0].length]);
}
