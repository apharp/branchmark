import type { Code, Construct, Extension, State } from "micromark-util-types";

/** How `#tags` are written in a note's text, for the server and the web app alike. The rules follow Obsidian: letters, numbers, `_`, `-`, `/` and symbols such as emoji, with at least one that is not a digit. */

declare module "micromark-util-types" { interface TokenTypeMap { hashTag: "hashTag" } }

const ENDS = /[\s\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\]/;
const DIGIT = /\d/;

/** Where the tag starting at `from` ends, or -1. A tag follows a space or starts its line, so `C#` and addresses are not tags. */
export function tagEnd(text: string, from: number): number {
  if (text[from] !== "#" || (from > 0 && !/\s/.test(text[from - 1]!))) return -1;
  let at = from + 1;
  let word = false;
  for (; at < text.length && !ENDS.test(text[at]!); at++) word ||= !/[\d/]/.test(text[at]!);
  return word ? at : -1;
}

/** A tag as it is compared: without `#`, spare slashes or capitals. Empty when nothing is left. */
export const tagKey = (tag: string) => cleanTag(tag).toLowerCase();
export const cleanTag = (tag: string) => tag.normalize("NFC").replace(/^#/, "").split("/").filter(Boolean).join("/");

/** Teaches micromark these tags. Code, comments and addresses are handled by micromark itself. */
export function tagSyntax(): Extension {
  const space = (code: Code) => code === null || code < 0 || /\s/.test(String.fromCharCode(code));
  const construct: Construct = { name: "hashTag", previous: space, tokenize(effects, ok, nok) {
    let word = false;
    const inside: State = (code) => {
      const char = code === null || code < 0 ? " " : String.fromCharCode(code);
      if (ENDS.test(char)) { if (!word) return nok(code); effects.exit("hashTag"); return ok(code); }
      word ||= !DIGIT.test(char) && char !== "/";
      effects.consume(code);
      return inside;
    };
    return (code) => { effects.enter("hashTag"); effects.consume(code); return inside; };
  } };
  return { text: { 35: construct } };
}
