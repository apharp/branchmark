import { syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import { Facet, Prec, StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Diagram } from "./diagram.tsx";
import { readWiki } from "../shared/wiki.ts";
import { isPicture } from "./files.ts";
import { NO_NOTE, WikiLink, bookOf, wikiAddress } from "./links.tsx";
import { destination, navigate, tagUrl } from "./paths.ts";
import { Markdown, Picture, Properties, WikiPicture } from "./reader.tsx";

/**
 * Live preview: the Markdown itself, drawn as it will look. Marks such as ** are hidden, and tables and diagrams are drawn,
 * except where the cursor is. Only the drawing changes. The text in the editor is always exactly the note's Markdown.
 */

export interface Place { vault: string; path: string; /** Opens a link as written in the note. */ follow: (href: string) => void; /** Opens a `[[link]]`, given what is between the brackets. */ followWiki: (inner: string) => void }
const place = Facet.define<Place, Place>({ combine: (all) => all[0] ?? { vault: "", path: "", follow: () => {}, followWiki: () => {} } });

// Where the Markdown shows. Nowhere while the editor is not in use, and unchanged while a mouse button is held,
// so that text does not move under the pointer and turn a click into a selection.
interface Span { from: number; to: number }
interface Attention { focused: boolean; held: boolean; shown: readonly Span[] }
const attend = StateEffect.define<{ focused?: boolean; held?: boolean }>();
const attention = StateField.define<Attention>({
  create: () => ({ focused: false, held: false, shown: [] }),
  update(old, tr) {
    let { focused, held } = old;
    for (const e of tr.effects) if (e.is(attend)) ({ focused = focused, held = held } = e.value);
    if (held && !tr.docChanged) return focused === old.focused && old.held ? old : { focused, held, shown: old.shown };
    const shown = focused || searchPanelOpen(tr.state) ? tr.state.selection.ranges.map(({ from, to }) => ({ from, to })) : [];
    const same = shown.length === old.shown.length && shown.every((s, i) => s.from === old.shown[i]!.from && s.to === old.shown[i]!.to);
    return same && focused === old.focused && held === old.held ? old : { focused, held, shown: same ? old.shown : shown };
  },
});
const touches = (shown: readonly Span[], from: number, to: number) => shown.some((s) => s.from <= to && s.to >= from);
/** For whole blocks: a selection that only passes over one leaves it drawn. */
const enters = (shown: readonly Span[], from: number, to: number) => shown.some((s) => s.from <= to && s.to >= from && !(s.from < from && s.to > to));

const attentionEvents = [
  // Not focusChangeEffect: its notice is lost when anything else changes within the same moment.
  ViewPlugin.fromClass(class {
    view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
      for (const name of ["mouseup", "dragend", "blur"]) addEventListener(name, this.release, true);
      view.contentDOM.addEventListener("focus", this.enter);
      view.contentDOM.addEventListener("blur", this.leave);
      if (view.hasFocus) setTimeout(this.enter);
    }
    enter = () => { if (this.view.dom.isConnected && this.view.state.field(attention, false)?.focused === false) this.view.dispatch({ effects: attend.of({ focused: true }) }); };
    // Switching to another window is not leaving the editor, and it stays the active element then.
    leave = () => setTimeout(() => { if (this.view.dom.isConnected && document.activeElement !== this.view.contentDOM && this.view.state.field(attention, false)?.focused) this.view.dispatch({ effects: attend.of({ focused: false }) }); });
    // After the click that follows, which would miss a link redrawn under the pointer.
    release = () => setTimeout(() => { if (this.view.state.field(attention, false)?.held) this.view.dispatch({ effects: attend.of({ held: false }) }); });
    destroy() {
      for (const name of ["mouseup", "dragend", "blur"]) removeEventListener(name, this.release, true);
      this.view.contentDOM.removeEventListener("focus", this.enter);
      this.view.contentDOM.removeEventListener("blur", this.leave);
    }
  }),
  Prec.highest(EditorView.domEventHandlers({ mousedown(event, view) { if (event.button === 0) view.dispatch({ effects: attend.of({ held: true, focused: true }) }); return false; } })),
];

// Parts drawn by React.

const roots = new WeakMap<HTMLElement, { root: Root; sizes: ResizeObserver }>();
/** Last known heights, so that scrolling past something not drawn yet does not jump. */
const heights = new Map<string, number>();

abstract class Drawn extends WidgetType {
  abstract readonly key: string;
  abstract content(view: EditorView): ReactNode;
  tag = "div";
  className = "";
  /** Where a click puts the cursor, counted from the start of the widget. Null leaves clicks alone. */
  click(_: HTMLElement, __: EditorView, ___: number): number | null { return null; }
  override eq(other: Drawn) { return other.constructor === this.constructor && other.key === this.key; }
  override toDOM(view: EditorView) {
    const dom = document.createElement(this.tag);
    dom.className = this.className;
    const root = createRoot(dom);
    const sizes = new ResizeObserver(() => { if (dom.isConnected) { heights.set(this.key, dom.offsetHeight); view.requestMeasure(); } });
    sizes.observe(dom);
    roots.set(dom, { root, sizes });
    root.render(this.content(view));
    dom.addEventListener("mousedown", (event) => {
      if (event.button || (event.target as HTMLElement).closest("a, button, input, dialog")) return;
      const at = this.click(event.target as HTMLElement, view, view.posAtDOM(dom));
      if (at === null) return;
      event.preventDefault();
      view.focus();
      view.dispatch({ selection: { anchor: Math.min(at, view.state.doc.length) } });
    });
    return dom;
  }
  override updateDOM(dom: HTMLElement, view: EditorView) {
    const found = roots.get(dom);
    if (!found || dom.dataset.fixed) return false;
    found.root.render(this.content(view));
    return true;
  }
  override destroy(dom: HTMLElement) {
    const found = roots.get(dom);
    roots.delete(dom);
    found?.sizes.disconnect();
    if (found) setTimeout(() => found.root.unmount()); // React may be in the middle of drawing
  }
  override get estimatedHeight() { return heights.get(this.key) ?? -1; }
  override ignoreEvent() { return true; }
}

class PropertiesWidget extends Drawn {
  readonly key: string;
  override className = "lp-block prose";
  readonly at: Place;
  constructor(key: string, at: Place) { super(); this.key = key; this.at = at; }
  override eq(other: Drawn) { return super.eq(other) && (other as PropertiesWidget).at === this.at; }
  content() { return <Properties vault={this.at.vault} text={this.key} link={(inner) => <WikiLink vault={this.at.vault} path={this.at.path} inner={inner} onHash={(hash) => this.at.follow(`#${hash}`)} onMissing={this.at.followWiki} />} />; }
  override click(_: HTMLElement, view: EditorView, at: number) { return view.state.doc.lineAt(at).to + 1; }
  override updateDOM() { return false; }
}

class TableWidget extends Drawn {
  readonly key: string;
  readonly at: Place;
  override className = "lp-block prose";
  constructor(key: string, at: Place) { super(); this.key = key; this.at = at; }
  override eq(other: Drawn) { return super.eq(other) && (other as TableWidget).at === this.at; }
  content() { return <Markdown vault={this.at.vault} path={this.at.path} text={this.key} onHash={(hash) => this.at.follow(`#${hash}`)} onMissing={this.at.followWiki} />; }
  /** The end of the cell that was clicked. */
  override click(target: HTMLElement, view: EditorView, at: number) {
    const { doc } = view.state;
    const cell = target.closest<HTMLTableCellElement>("td, th");
    const row = cell?.closest("tr")?.rowIndex ?? 0;
    const line = doc.line(Math.min(doc.lineAt(at).number + (row ? row + 1 : 0), doc.lines));
    const cells: number[] = [];
    syntaxTree(view.state).iterate({ from: line.from, to: line.to, enter: (n) => { if (n.name === "TableCell" && n.from >= line.from && n.to <= line.to) cells.push(n.to); } });
    return (cell && cells.length === cell.parentElement!.children.length ? cells[cell.cellIndex] : undefined) ?? line.to;
  }
  override updateDOM() { return false; }
}

class DiagramWidget extends Drawn {
  readonly key: string;
  /** Whether its text is showing above it. */
  readonly open: boolean;
  override className = "lp-block prose";
  constructor(key: string, open: boolean) { super(); this.key = key; this.open = open; }
  override eq(other: Drawn) { return super.eq(other) && (other as DiagramWidget).open === this.open; }
  content() { return <Diagram code={this.key} />; }
  override click(_: HTMLElement, view: EditorView, at: number) { return this.open ? null : view.state.doc.lineAt(at).to + 1; }
}

class PictureWidget extends Drawn {
  readonly src: string;
  readonly alt: string;
  readonly at: Place;
  readonly key: string;
  readonly open: boolean;
  override tag = "span";
  override className = "lp-picture";
  constructor(src: string, alt: string, at: Place, open: boolean) { super(); this.src = src; this.alt = alt; this.at = at; this.open = open; this.key = JSON.stringify([src, alt, at.vault, at.path]); }
  override eq(other: Drawn) { return super.eq(other) && (other as PictureWidget).open === this.open; }
  content() { return <Picture vault={this.at.vault} path={this.at.path} src={this.src} alt={this.alt} />; }
  override click(_: HTMLElement, __: EditorView, at: number) { return this.open ? null : at + 2; }
  override get estimatedHeight() { return -1; }
}

class WikiPictureWidget extends PictureWidget {
  constructor(inner: string, at: Place, open: boolean) { super(inner, "[[", at, open); }
  override content() { return <WikiPicture vault={this.at.vault} path={this.at.path} inner={this.src} />; }
  override click(_: HTMLElement, __: EditorView, at: number) { return this.open ? null : at + 3; }
}

/** Stands for the `#` between a note and a heading. */
class Arrow extends WidgetType {
  override eq() { return true; }
  override toDOM() { const dom = document.createElement("span"); dom.textContent = " > "; return dom; }
  override ignoreEvent() { return false; }
}

/** Something small that stands in for marks. */
class Mark extends WidgetType {
  readonly kind: "bullet" | "rule";
  constructor(kind: "bullet" | "rule") { super(); this.kind = kind; }
  override eq(other: Mark) { return other.kind === this.kind; }
  override toDOM() {
    const dom = document.createElement("span");
    dom.className = `lp-${this.kind}`;
    if (this.kind === "bullet") dom.textContent = "•";
    return dom;
  }
  override ignoreEvent() { return false; }
}

class Checkbox extends WidgetType {
  readonly done: boolean;
  readonly fixed: boolean;
  constructor(done: boolean, fixed: boolean) { super(); this.done = done; this.fixed = fixed; }
  override eq(other: Checkbox) { return other.done === this.done && other.fixed === this.fixed; }
  override toDOM(view: EditorView) {
    const dom = document.createElement("span");
    dom.className = "lp-check";
    const box = dom.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.checked = this.done;
    box.disabled = this.fixed;
    box.tabIndex = -1; // Ctrl/Cmd+Enter does the same from the keyboard
    box.setAttribute("aria-label", "Done");
    box.addEventListener("mousedown", (e) => e.preventDefault()); // keeps the cursor where it is
    box.addEventListener("click", (e) => { e.preventDefault(); toggleTask(view, view.posAtDOM(dom)); });
    return dom;
  }
  override ignoreEvent() { return true; }
}

function toggleTask(view: EditorView, pos: number) {
  const line = view.state.doc.lineAt(pos);
  const found = /^([\s>]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])\]/.exec(line.text);
  if (!found || view.state.readOnly) return false;
  const at = line.from + found[1]!.length;
  view.dispatch({ changes: { from: at, to: at + 1, insert: found[2] === " " ? "x" : " " }, userEvent: "input" });
  return true;
}

// Blocks that are replaced as a whole. These change line heights, so they cannot depend on what is on screen.

interface Blocks { deco: DecorationSet; /** Those drawn in place of their text. */ closed: Span[] }

function findBlocks(state: EditorState): Blocks {
  const { shown } = state.field(attention);
  const at = state.facet(place);
  const { doc } = state;
  const deco: Range<Decoration>[] = [];
  const closed: Span[] = [];
  const replace = (from: number, to: number, widget: WidgetType) => { closed.push({ from, to }); deco.push(Decoration.replace({ widget, block: true }).range(from, to)); };
  syntaxTree(state).iterate({ enter(node) {
    if (node.name === "Document" || node.name === "Body") return true;
    if (node.name !== "Frontmatter" && node.name !== "Table" && node.name !== "FencedCode") return false;
    const from = doc.lineAt(node.from).from;
    const to = doc.lineAt(node.to > node.from && doc.sliceString(node.to - 1, node.to) === "\n" ? node.to - 1 : node.to).to;
    const open = enters(shown, from, to);
    if (node.name === "Table") { if (!open) replace(from, to, new TableWidget(doc.sliceString(from, to), at)); }
    else if (node.name === "Frontmatter") { if (!open && doc.sliceString(from, to).split("\n").length > 2) replace(from, to, new PropertiesWidget(doc.sliceString(from, to), at)); }
    else {
      const parts = node.node;
      const info = parts.getChild("CodeInfo");
      // A block that is not closed yet reaches to the end of the note.
      if (!info || !/^mermaid\b/i.test(doc.sliceString(info.from, info.to)) || parts.getChildren("CodeMark").length < 2) return false;
      const code = doc.sliceString(doc.lineAt(from).to + 1, doc.lineAt(to).from - 1);
      if (!code.trim() || doc.lineAt(from).number + 1 >= doc.lineAt(to).number) return false;
      if (open) deco.push(Decoration.widget({ widget: new DiagramWidget(code, true), block: true, side: 1 }).range(to));
      else replace(from, to, new DiagramWidget(code, false));
    }
    return false;
  } });
  return { deco: Decoration.set(deco, true), closed };
}

const blocks = StateField.define<Blocks>({
  create: findBlocks,
  update(old, tr) {
    const same = !tr.docChanged && syntaxTree(tr.state) === syntaxTree(tr.startState) && tr.state.field(attention).shown === tr.startState.field(attention, false)?.shown; // missing while switching to this view
    return same ? old : findBlocks(tr.state);
  },
  provide: (field) => EditorView.decorations.from(field, (b) => b.deco),
});

// Everything inside lines, worked out for what is on screen.

const STEP = 26;
const hide = Decoration.replace({});
const muted = Decoration.mark({ class: "lp-mark" });
const [bold, italic, strike, code, done, item] = ["strong", "em", "strike", "code", "done", "item"].map((name) => Decoration.mark({ class: `lp-${name}` })) as [Decoration, Decoration, Decoration, Decoration, Decoration, Decoration];
const bullet = Decoration.replace({ widget: new Mark("bullet") });
const rule = Decoration.replace({ widget: new Mark("rule") });
const arrow = Decoration.replace({ widget: new Arrow() });

interface Line { classes: Set<string>; pad: number; quotes: number }

/** The address a link leads to, looking up `[text][name]` elsewhere in the note. */
function address(state: EditorState, node: SyntaxNode): string | null {
  const text = (n: SyntaxNode) => state.sliceDoc(n.from, n.to);
  const url = node.getChild("URL");
  if (url) return text(url).replace(/^<([^]*)>$/, "$1");
  const label = node.getChild("LinkLabel");
  if (!label) return null; // [text] alone is rarely meant as a link
  const bare = (s: string) => s.slice(1, -1).trim().toLowerCase().replace(/\s+/g, " ");
  const wanted = bare(text(label)) || bare(state.sliceDoc(node.from + (node.name === "Image" ? 1 : 0), label.from));
  for (const [, name, angled, plain] of state.doc.toString().matchAll(/^ {0,3}(\[[^\]\n]+\]):[ \t]*(?:<([^>\n]*)>|(\S+))/gm)) if (bare(name!) === wanted) return angled ?? plain ?? null;
  return null;
}

function drawInline(view: EditorView): DecorationSet {
  const { state } = view;
  const { doc } = state;
  const { shown } = state.field(attention);
  const { closed } = state.field(blocks);
  const at = state.facet(place);
  const deco: Range<Decoration>[] = [];
  const lines = new Map<number, Line>();
  const lineInfo = (from: number) => { let l = lines.get(from); if (!l) lines.set(from, l = { classes: new Set(), pad: 0, quotes: 0 }); return l; };
  const put = (d: Decoration, from: number, to: number) => { if (to > from) deco.push(d.range(from, to)); };
  const seen = new Set<string>(); // a node may reach into several visible parts
  for (const { from: top, to: end } of view.visibleRanges) {
    const eachLine = (from: number, to: number, visit: (line: { from: number; to: number; text: string; number: number }) => void) => {
      for (let line = doc.lineAt(Math.max(from, top)); line.from <= Math.min(to, end); line = doc.line(line.number + 1)) { visit(line); if (line.number === doc.lines) return; }
    };
    const items: { from: number; to: number; mark: SyntaxNode; depth: number }[] = [];
    const quoteEnds = new Map<number, number>();
    const enter = (node: SyntaxNodeRef): boolean | void => {
      const { name, from, to } = node;
      if (closed.some((c) => c.from <= from && c.to >= to)) return false;
      const key = `${name}:${from}:${to}`;
      const again = seen.has(key);
      seen.add(key);
      const near = () => touches(shown, from, to);
      const line = () => doc.lineAt(from);

      if (/^(ATX|Setext)Heading\d$/.test(name)) { eachLine(from, to, (l) => lineInfo(l.from).classes.add("lp-h").add(`lp-h${name.at(-1)}`)); return; }
      if (name === "ListItem") {
        let depth = 1;
        for (let p = node.node.parent; p; p = p.parent) if (p.name === "ListItem") depth++;
        const mark = node.node.getChild("ListMark");
        if (mark) items.push({ from, to, mark, depth });
        return;
      }
      if (name === "Blockquote") return;
      if (name === "FencedCode" || name === "CodeBlock") {
        const [first, last] = [line().number, doc.lineAt(to).number];
        eachLine(from, to, (l) => { const c = lineInfo(l.from).classes.add("lp-code-line"); if (l.number === first) c.add("lp-first"); if (l.number === last) c.add("lp-last"); });
        return;
      }
      if (again) return;
      switch (name) {
        case "HeaderMark": {
          const l = line();
          if (node.node.parent?.name.startsWith("Setext") || touches(shown, l.from, l.to)) return put(muted, from, to);
          const rest = doc.sliceString(from, l.to);
          return from === l.from + /^\s*/.exec(l.text)![0].length ? put(hide, l.from, from + /^#+[ \t]*/.exec(rest)![0].length) : put(hide, from - /[ \t]*$/.exec(doc.sliceString(l.from, from))![0].length, l.to);
        }
        case "QuoteMark": {
          const l = line();
          const after = to + (doc.sliceString(to, to + 1) === " " && to < l.to ? 1 : 0);
          lineInfo(l.from).quotes++;
          quoteEnds.set(l.from, after);
          return put(touches(shown, l.from, l.to) ? muted : hide, from, after);
        }
        case "StrongEmphasis": case "Emphasis": case "Strikethrough": case "InlineCode": {
          put({ StrongEmphasis: bold, Emphasis: italic, Strikethrough: strike, InlineCode: code }[name], from, to);
          const d = near() ? muted : hide;
          for (let c = node.node.firstChild; c; c = c.nextSibling) if (/^(Emphasis|Strikethrough|Code)Mark$/.test(c.name)) put(d, c.from, c.to);
          return;
        }
        case "Escape": if (!near()) put(hide, from, from + 1); return;
        case "HorizontalRule": if (!near()) put(rule, from, to); return;
        case "CodeInfo": put(muted, from, to); return;
        case "CodeMark": {
          const block = node.node.parent;
          if (block?.name === "FencedCode") put(touches(shown, block.from, block.to) ? muted : hide, from, to);
          return;
        }
        case "Task": {
          const marker = node.node.getChild("TaskMarker");
          if (marker && /x/i.test(doc.sliceString(marker.from, marker.to))) put(done, marker.to, to);
          return;
        }
        case "Image": {
          const src = address(state, node.node);
          if (src === null || doc.lineAt(to).from !== line().from) return;
          const marks = node.node.getChildren("LinkMark");
          const widget = new PictureWidget(src, doc.sliceString(from + 2, marks[1]?.from ?? from + 2), at, near());
          deco.push(near() ? Decoration.widget({ widget, side: 1 }).range(to) : Decoration.replace({ widget }).range(from, to));
          return false;
        }
        case "Link": case "Autolink": {
          const href = address(state, node.node);
          if (href === null) return;
          const marks = node.node.getChildren("LinkMark");
          const [open, close] = [marks[0], marks[1]];
          if (!open || !close || close.from <= open.to) return;
          const near_ = near();
          put(linkMark(at, name === "Autolink" && !/^[a-z][a-z0-9+.-]*:/i.test(href) ? `mailto:${href}` : href, near_), open.to, close.from);
          if (near_) { put(muted, from, open.to); put(muted, close.from, to); }
          else {
            put(hide, from, open.to);
            // The address may be on a second line. Lines cannot be joined here, so each part is hidden.
            eachLine(close.from, to, (l) => put(hide, Math.max(l.from, close.from), Math.min(l.to, to)));
          }
          return;
        }
        case "WikiLink": {
          const start = from + (doc.sliceString(from, from + 1) === "!" ? 3 : 2);
          const inner = doc.sliceString(start, to - 2);
          const wiki = readWiki(inner);
          const close = near();
          if (start === from + 3 && isPicture(wiki.target)) {
            const widget = new WikiPictureWidget(inner, at, close);
            deco.push(close ? Decoration.widget({ widget, side: 1 }).range(to) : Decoration.replace({ widget }).range(from, to));
            return false;
          }
          const bar = wiki.label === null ? -1 : inner.indexOf("|");
          put(wikiMark(at, inner, wiki, close), start, to - 2);
          put(close ? muted : hide, from, close ? start : start + bar + 1);
          put(close ? muted : hide, to - 2, to);
          if (!close && bar < 0) for (const { index } of inner.matchAll(/#/g)) put(inner.slice(0, index).trim() ? arrow : hide, start + index, start + index + 1);
          return false;
        }
        case "HashTag": {
          const url = tagUrl(at.vault, doc.sliceString(from + 1, to));
          return put(Decoration.mark({ tagName: "a", class: `lp-link lp-tag ${near() ? "lp-open" : ""}`, attributes: { "data-href": url, "data-tag": "true", draggable: "false", href: url, title: "Show the notes with this tag" } }), from, to);
        }
        case "URL": {
          if (/^(Link|Image|Autolink|LinkReference)$/.test(node.node.parent?.name ?? "")) return;
          const text = doc.sliceString(from, to);
          put(linkMark(at, /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : text.includes("@") ? `mailto:${text}` : `https://${text}`, near()), from, to);
        }
      }
    };
    syntaxTree(state).iterate({ from: top, to: end, enter });

    // Lists line up by depth, however many spaces the note uses.
    for (const { from, to, mark, depth } of items) {
      const first = doc.lineAt(from);
      const start = quoteEnds.get(first.from) ?? first.from;
      const own = doc.lineAt(mark.from).from === first.from;
      const width = mark.to - start + 1;
      const hideSpace = (l: { from: number; to: number }, most: number) => {
        const begin = quoteEnds.get(l.from) ?? l.from;
        const space = /^[ \t]*/.exec(doc.sliceString(begin, Math.min(l.to, begin + most)))![0].length;
        if (space && !seen.has(`space:${l.from}`) && !touches(shown, l.from, begin + space - 1)) { seen.add(`space:${l.from}`); put(hide, begin, begin + space); }
      };
      eachLine(from, to, (l) => {
        const info = lineInfo(l.from);
        info.pad = Math.max(info.pad, depth);
        if (l.from !== first.from && !items.some((i) => i.depth > depth && i.from <= l.to && i.to >= l.from)) hideSpace(l, width);
      });
      if (!own || first.from < doc.lineAt(top).from || seen.has(`item:${mark.from}`)) continue;
      seen.add(`item:${mark.from}`);
      // A list may begin on the line of another, as in "- - text".
      if (!items.some((i) => i.depth < depth && doc.lineAt(i.mark.from).from === first.from)) { lineInfo(first.from).classes.add("lp-hang"); hideSpace(first, mark.from - start); }
      const after = Math.min(mark.to + 1, first.to);
      const task = mark.nextSibling?.name === "Task" ? mark.nextSibling.getChild("TaskMarker") : null;
      if (task && !touches(shown, mark.from, task.to)) put(Decoration.replace({ widget: new Checkbox(/x/i.test(doc.sliceString(task.from, task.to)), state.readOnly) }), mark.from, Math.min(task.to + 1, first.to));
      else if (/^[-*+]$/.test(doc.sliceString(mark.from, mark.to)) && !touches(shown, mark.from, mark.to)) put(bullet, mark.from, after);
      else put(item, mark.from, after);
    }
  }
  for (const [from, { classes, pad, quotes }] of lines) {
    if (pad) classes.add("lp-item");
    if (quotes) classes.add("lp-quote");
    if (classes.size) deco.push(Decoration.line({ class: [...classes].join(" "), attributes: { style: `--pad: ${pad * STEP}px; --quotes: ${quotes}` } }).range(from));
  }
  return Decoration.set(deco, true);
}

const linkMark = (at: Place, href: string, open: boolean) => {
  const to = destination(at.vault, at.path, href);
  return Decoration.mark({ tagName: "a", class: `lp-link ${open ? "lp-open" : ""} ${to ? "" : "lp-dead"}`,
    attributes: { "data-href": href, draggable: "false", ...(to && { href: to.url }), title: to ? href : "This cannot be opened from here" } });
};

const wikiMark = (at: Place, inner: string, wiki: ReturnType<typeof readWiki>, open: boolean) => {
  const found = bookOf(at.vault).look(at.path, wiki.target);
  const to = found ? wikiAddress(at.vault, found, wiki) : null;
  return Decoration.mark({ tagName: "a", class: `lp-link ${open ? "lp-open" : ""} ${found === null ? "lp-missing" : found && !to ? "lp-dead" : ""}`,
    attributes: { "data-href": inner, "data-wiki": "true", draggable: "false", ...(to && { href: to.url }), title: found === null ? NO_NOTE : found ?? inner } });
};

const redraw = StateEffect.define<null>();
const inline = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  destroy: () => void;
  constructor(view: EditorView) {
    this.decorations = drawInline(view);
    this.destroy = bookOf(view.state.facet(place).vault).subscribe(() => { if (view.dom.isConnected && !view.composing) view.dispatch({ effects: redraw.of(null) }); });
  }
  update(update: ViewUpdate) {
    // Changing the text's surroundings while a word is being composed would cut the composing short.
    if (update.view.composing && update.docChanged) { this.decorations = this.decorations.map(update.changes); return; }
    if (update.docChanged || update.viewportChanged || syntaxTree(update.state) !== syntaxTree(update.startState) || update.transactions.some((t) => t.effects.some((e) => e.is(redraw))) ||
      update.state.field(attention).shown !== update.startState.field(attention).shown || update.state.readOnly !== update.startState.readOnly) this.decorations = drawInline(update.view);
  }
}, {
  decorations: (plugin) => plugin.decorations,
  eventHandlers: { compositionend(_, view) { setTimeout(() => { if (view.dom.isConnected && !view.composing) view.dispatch({ effects: redraw.of(null) }); }, 50); } },
});

// Following links: a click on a drawn link, or Ctrl/Cmd+click when its Markdown shows.

let pressed: HTMLElement | null = null;
const links = EditorView.domEventHandlers({
  mousedown(event) {
    const link = (event.target as HTMLElement).closest<HTMLElement>("a.lp-link");
    pressed = link && event.button === 0 && !event.shiftKey && (event.metaKey || event.ctrlKey || !link.classList.contains("lp-open")) ? link : null;
    return pressed !== null && (event.metaKey || event.ctrlKey); // otherwise this would add a second cursor
  },
  click(event, view) {
    const link = (event.target as HTMLElement).closest<HTMLElement>("a.lp-link");
    if (!link) return false;
    event.preventDefault();
    const href = link.dataset.href!;
    if (pressed?.dataset.href === href && view.state.selection.main.empty) { const at = view.state.facet(place); link.dataset.tag ? navigate(href) : link.dataset.wiki ? at.followWiki(href) : at.follow(href); }
    pressed = null;
    return true;
  },
});

/** Opens the link at the cursor, or ticks the task on its line. */
const activate = (view: EditorView) => {
  const { head } = view.state.selection.main;
  for (const side of [-1, 1] as const)
    for (let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(head, side); node; node = node.parent)
      if (node.name === "WikiLink") { const text = view.state.sliceDoc(node.from, node.to); view.state.facet(place).followWiki(text.slice(text.startsWith("!") ? 3 : 2, -2)); return true; }
      else if (node.name === "HashTag") { navigate(tagUrl(view.state.facet(place).vault, view.state.sliceDoc(node.from + 1, node.to))); return true; }
      else if (node.name === "Link" || node.name === "Autolink") {
        const href = address(view.state, node);
        if (href !== null) { view.state.facet(place).follow(href); return true; }
      }
  return toggleTask(view, head);
};

/** The arrow keys would jump over a drawn table or diagram. This goes into its text instead. */
const intoBlock = (forward: boolean) => (view: EditorView) => {
  const { main, ranges } = view.state.selection;
  if (!main.empty || ranges.length > 1) return false;
  const next = view.moveVertically(main, forward).head;
  const { closed } = view.state.field(blocks);
  const line = view.state.doc.lineAt(main.head);
  const inLine = next >= line.from && next <= line.to;
  const [a, b] = [view.coordsAtPos(main.head), view.coordsAtPos(next)];
  if (inLine && next !== main.head && a && b && Math.abs(a.top - b.top) > 3) return false; // another row of the same long line
  const found = forward ? closed.find((c) => c.from > main.head && (c.from <= next || c.from === line.to + 1)) : closed.findLast((c) => c.to < main.head && (c.to >= next || c.to === line.from - 1));
  if (!found) return false;
  view.dispatch({ selection: { anchor: forward ? found.from : found.to }, scrollIntoView: true, userEvent: "select" });
  return true;
};

export const livePreview = (at: Place): Extension => [
  place.of(at), attention, attentionEvents, blocks, inline, links, EditorView.editorAttributes.of({ class: "live" }),
  Prec.high(keymap.of([{ key: "ArrowDown", run: intoBlock(true) }, { key: "ArrowUp", run: intoBlock(false) }, { key: "Mod-Enter", run: activate }])),
];
