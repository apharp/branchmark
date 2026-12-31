import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { api, query } from "./api.ts";
import { headings } from "./headings.ts";
import { bookOf } from "./links.tsx";
import { parentOf, title } from "./paths.ts";

/** Puts a choice in place of what was typed, and ends the link if it has no end yet. */
const put = (text: string) => (view: EditorView, _: Completion, from: number, to: number) => {
  const rest = view.state.sliceDoc(to, view.state.doc.lineAt(to).to);
  const [, old = "", next = ""] = /^([^[\]|#]*)(\]\]|\\?\||#)/.exec(rest) ?? [];
  const closed = next === "]]";
  view.dispatch({ changes: { from, to: to + old.length, insert: text + (next ? "" : "]]") }, selection: { anchor: from + text.length + (next && !closed ? 0 : 2) }, userEvent: "input.complete", scrollIntoView: true });
};
/** A heading as a link writes it: without the characters that would end the link. */
const plain = (heading: string) => heading.replace(/[#|^[\]\\]+/g, " ").replace(/\s+/g, " ").trim();

/** Offers notes after `[[`, and a note's headings after `#`. */
export const linkCompletion = (vault: string, path: string) => autocompletion({ icons: false, override: [async (context: CompletionContext): Promise<CompletionResult | null> => {
  const { state, pos } = context;
  const line = state.doc.lineAt(pos);
  const typed = /\[\[([^[\]|]*)$/.exec(line.text.slice(0, pos - line.from))?.[1];
  if (typed === undefined) return null;
  for (let node: { name: string; parent: any } | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) if (/Code|Comment|HTMLBlock/.test(node.name)) return null;
  try {
    const hash = typed.lastIndexOf("#");
    if (hash < 0) {
      const { items } = await api<{ items: { path: string; text: string }[] }>("GET", `/vaults/${vault}/links/suggest${query({ from: path, q: typed })}`);
      return { from: pos - typed.length, filter: false, options: items.map((i) => ({ label: title(i.path), detail: parentOf(i.path), apply: put(i.text) })) };
    }
    const target = typed.slice(0, typed.indexOf("#")).trim();
    const to = target ? await bookOf(vault).find(path, target) : path;
    if (!to || !/\.md$/i.test(to)) return null;
    const text = to === path ? state.doc.toString() : (await api<{ content: string }>("GET", `/vaults/${vault}/notes${query({ path: to })}`)).content;
    const seen = new Set<string>();
    return { from: pos - (typed.length - hash - 1), validFor: /^[^[\]|#]*$/, options: headings(text).flatMap((h, i) => {
      const name = plain(h.text);
      return !name || seen.has(name) ? [] : (seen.add(name), [{ label: name, detail: `Heading ${h.level}`, apply: put(name), boost: -i / 100 }]);
    }) };
  } catch { return null; } // typing goes on without help
}] });
