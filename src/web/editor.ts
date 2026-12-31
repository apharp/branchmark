import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorSelection, EditorState, Transaction, type ChangeSet, type Text } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { startCompletion } from "@codemirror/autocomplete";
import { tags } from "@lezer/highlight";
import type { MarkdownConfig } from "@lezer/markdown";
import { tagEnd } from "../shared/tags.ts";
import { wikiEnd } from "../shared/wiki.ts";
import { linkCompletion } from "./complete.ts";
import { livePreview, type Place } from "./live.tsx";
import { uploads, type AddFile } from "./uploads.ts";

/** Teaches the editor `[[links]]`. */
const wikiLinks: MarkdownConfig = {
  defineNodes: [{ name: "WikiLink", style: tags.link }],
  parseInline: [{ name: "WikiLink", before: "Link", parse(cx, next, pos) {
    if (next !== 91 && next !== 33) return -1;
    const end = wikiEnd(cx.text, pos - cx.offset);
    return end < 0 ? -1 : cx.addElement(cx.elt("WikiLink", pos, end + cx.offset));
  } }],
};

/** Teaches the editor `#tags`. */
const hashTags: MarkdownConfig = {
  defineNodes: [{ name: "HashTag", style: tags.link }],
  parseInline: [{ name: "HashTag", parse(cx, next, pos) {
    if (next !== 35) return -1;
    const end = tagEnd(cx.text, pos - cx.offset);
    return end < 0 ? -1 : cx.addElement(cx.elt("HashTag", pos, end + cx.offset));
  } }],
};

/** Marks a change that came from the server, so it is not sent back. */
const fromServer = Annotation.define<boolean>();

/** Puts marks around the selection, or takes them away. */
export const wrap = (mark: string) => (view: EditorView) => {
  view.dispatch(view.state.changeByRange((range) => {
    const { doc } = view.state;
    const [before, after] = [doc.sliceString(range.from - mark.length, range.from), doc.sliceString(range.to, range.to + mark.length)];
    // A single * next to another * belongs to bold text.
    const single = mark.length > 1 || (doc.sliceString(range.from - 2, range.from) !== "**" || doc.sliceString(range.from - 3, range.from) === "***");
    if (before === mark && after === mark && single)
      return { changes: [{ from: range.from - mark.length, to: range.from }, { from: range.to, to: range.to + mark.length }], range: EditorSelection.range(range.from - mark.length, range.to - mark.length) };
    return { changes: [{ from: range.from, insert: mark }, { from: range.to, insert: mark }], range: EditorSelection.range(range.from + mark.length, range.to + mark.length) };
  }), { userEvent: "input", scrollIntoView: true });
  view.focus();
  return true;
};

/** Starts every selected line with a mark, or takes it away when all of them have it. Other marks of its kind are replaced. */
export const startLines = (mark: string, kind: RegExp) => (view: EditorView) => {
  const { state } = view;
  const lines = new Map(state.selection.ranges.flatMap((r) => {
    const found = [];
    for (let at = state.doc.lineAt(r.from); ; at = state.doc.line(at.number + 1)) { found.push([at.number, at] as const); if (at.to >= r.to) return found; }
  }));
  const parts = [...lines.values()].filter((l) => l.text.trim() || lines.size === 1).map((line) => {
    const [, indent = "", old = ""] = new RegExp(`^(\\s*)(${kind.source})?`).exec(line.text) ?? [];
    return { from: line.from + indent.length, old };
  });
  const remove = parts.every((p) => p.old === mark);
  view.dispatch({ changes: parts.map(({ from, old }) => ({ from, to: from + old.length, insert: remove ? "" : mark })), userEvent: "input", scrollIntoView: true });
  view.focus();
  return true;
};

export const addLink = (view: EditorView) => {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to);
  view.dispatch({ changes: { from, to, insert: `[${text}]()` }, selection: { anchor: text ? from + text.length + 3 : from + 1 }, userEvent: "input", scrollIntoView: true });
  view.focus();
  return true;
};

/** Starts a link to a note, and offers names for it. */
export const addNoteLink = (view: EditorView) => {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to).replace(/[\r\n[\]|#]+/g, " ");
  view.dispatch({ changes: { from, to, insert: `[[${text}]]` }, selection: { anchor: from + 2 + text.length }, userEvent: "input", scrollIntoView: true });
  view.focus();
  startCompletion(view);
  return true;
};

export const LIST = /[-*+] \[[ xX]\] |[-*+] |\d+[.)] /;
export const HEADING = /#{1,6} /;

export interface EditorOptions { parent: HTMLElement; doc: Text; readOnly: boolean; label: string; live: boolean; place: Place; addFile: AddFile; onEdit: (changes: ChangeSet) => void; onSave: () => void }

export function makeEditor({ parent, doc, readOnly, label, live, place, addFile, onEdit, onSave }: EditorOptions) {
  const look = new Compartment();
  const looks = (live: boolean) => (live ? livePreview(place) : [lineNumbers(), highlightActiveLine()]);
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [
    look.of(looks(live)), uploads(addFile), ...(readOnly ? [] : [linkCompletion(place.vault, place.path)]), history(), drawSelection(), EditorView.lineWrapping, search({ top: true }),
    EditorState.allowMultipleSelections.of(true), EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
    EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "true" }),
    yamlFrontmatter({ content: markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [wikiLinks, hashTags] }) }), syntaxHighlighting(classHighlighter),
    keymap.of([
      { key: "Mod-s", preventDefault: true, run: () => { onSave(); return true; } },
      { key: "Mod-b", run: wrap("**") }, { key: "Mod-i", run: wrap("*") }, { key: "Mod-Shift-k", run: addLink },
      ...markdownKeymap, ...searchKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !update.transactions.some((t) => t.annotation(fromServer))) onEdit(update.changes);
    }),
  ] }) });
  /** The first line in sight, to keep one's place when the view changes. */
  const topLine = () => {
    const above = parent.closest(".scroll")!.getBoundingClientRect().top;
    return above <= view.documentTop ? 1 : view.state.doc.lineAt(view.lineBlockAtHeight(above - view.documentTop).from).number;
  };
  const goToLine = (n: number, select = false) => {
    const { from } = view.state.doc.line(Math.max(1, Math.min(n, view.state.doc.lines)));
    view.dispatch({ ...(select && { selection: { anchor: from } }), effects: EditorView.scrollIntoView(from, { y: "start", yMargin: 16 }) });
  };
  const setLive = (live: boolean) => {
    const line = topLine();
    view.dispatch({ effects: look.reconfigure(looks(live)) });
    if (line > 1) goToLine(line);
  };
  return { view, setLive, topLine, goToLine, replace: (changes: ChangeSet) => view.dispatch({ changes, annotations: [fromServer.of(true), Transaction.addToHistory.of(false)] }) };
}

export type Editor = ReturnType<typeof makeEditor>;
