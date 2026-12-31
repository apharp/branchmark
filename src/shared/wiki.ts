import type { Code, Construct, Effects, Extension, State } from "micromark-util-types";

/**
 * How `[[links]]` are written, for the server and the web app alike. The rules were compared with Obsidian 1.16.
 * A link stays on one line, is never empty, and starts at the last `[[` before its `]]`. `![[…]]` shows what it leads to.
 */

declare module "micromark-util-types" { interface TokenTypeMap { wikiLink: "wikiLink" } }

export interface Wiki {
  /** The note's name or path as written, or "" for the note the link is in. */
  target: string;
  /** What follows the first `#`: a heading, headings inside each other, or `^` and a block's name. */
  heading: string;
  /** The text to show instead, if there is one. */
  label: string | null;
}

/** Takes apart what stands between the brackets. In tables the bar is written `\|`. */
export function readWiki(inner: string): Wiki {
  const [, link = "", label] = /^([^|]*?)(?:\\?\|([^]*))?$/.exec(inner) ?? [];
  const hash = link.indexOf("#");
  return { target: (hash < 0 ? link : link.slice(0, hash)).trim(), heading: hash < 0 ? "" : link.slice(hash + 1).trim(), label: label?.trim() ? label.trim() : null };
}

/** What a link shows. */
export const wikiText = ({ target, heading, label }: Wiki) => label ?? [target, ...heading.split("#")].map((s) => s.trim()).filter(Boolean).join(" > ");

/** Teaches micromark these links. Code, comments and escaped brackets are handled by micromark itself. */
export function wikiSyntax(): Extension {
  const construct: Construct = { name: "wikiLink", tokenize };
  return { text: { 33: construct, 91: construct } };
}
const [BANG, OPEN, CLOSE] = [33, 91, 93];
function tokenize(effects: Effects, ok: State, nok: State): State {
  let empty = true;
  const eat = (code: Code, next: State): State => { effects.consume(code); return next; };
  const start: State = (code) => { effects.enter("wikiLink"); return code === BANG ? eat(code, first) : first(code); };
  const first: State = (code) => (code === OPEN ? eat(code, second) : nok(code));
  const second: State = (code) => (code === OPEN ? eat(code, inside) : nok(code));
  const inside: State = (code) => {
    if (code === null || (code < -2)) return nok(code); // the end of the line
    if (code === CLOSE) return eat(code, closing);
    if (code === OPEN) return eat(code, opening);
    if (code !== 32 && code !== -2 && code !== -1) empty = false;
    return eat(code, inside);
  };
  const opening: State = (code) => { empty = false; return code === OPEN ? nok(code) : inside(code); };
  const closing: State = (code) => {
    if (code !== CLOSE || empty) { empty = false; return code === CLOSE ? nok(code) : inside(code); }
    effects.consume(code);
    effects.exit("wikiLink");
    return ok;
  };
  return start;
}

/** The same rule for text elsewhere, such as in the editor. Returns where the link starting at `from` ends, or -1. */
export function wikiEnd(text: string, from: number): number {
  const start = from + (text[from] === "!" ? 3 : 2);
  if (!text.startsWith("[[", start - 2)) return -1;
  for (let at = start; at < text.length && !/[\r\n]/.test(text[at]!) && !text.startsWith("[[", at); at++)
    if (text.startsWith("]]", at)) return text.slice(start, at).trim() ? at + 2 : -1;
  return -1;
}
