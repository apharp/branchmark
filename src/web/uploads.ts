import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";

/** Adds a file to the vault and returns the Markdown that shows it. */
export type AddFile = (file: File) => Promise<string>;

class Waiting extends WidgetType {
  readonly name: string;
  constructor(name: string) { super(); this.name = name; }
  override toDOM() {
    const dom = document.createElement("span");
    dom.className = "uploading";
    dom.textContent = `Adding ${this.name}…`;
    return dom;
  }
}
const start = StateEffect.define<{ id: object; at: number; name: string }>();
const stop = StateEffect.define<object>();
/** Marks where each file will go, which moves along with the text around it. */
const places = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(old, tr) {
    let now = old.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(start)) now = now.update({ add: [Decoration.widget({ widget: new Waiting(e.value.name), id: e.value.id, side: 1 }).range(e.value.at)] });
      if (e.is(stop)) now = now.update({ filter: (_, __, d) => d.spec.id !== e.value });
    }
    return now;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Uploads files one after another, and puts each into the text once it has arrived. */
export async function insertFiles(view: EditorView, files: File[], at: number, add: AddFile) {
  const waiting = files.map((file) => ({ file, id: {} }));
  view.dispatch({ effects: waiting.map(({ file, id }) => start.of({ id, at, name: file.name })) });
  for (const [i, { file, id }] of waiting.entries()) {
    let text = "";
    try { text = await add(file); } catch { /* already reported */ }
    let to: number | null = null;
    view.state.field(places).between(0, view.state.doc.length, (from, _, d) => { if (d.spec.id === id) to = from; });
    if (to === null) continue;
    const insert = text && i < waiting.length - 1 ? `${text}\n` : text;
    view.dispatch({ effects: stop.of(id), ...(insert && { changes: { from: to, insert }, userEvent: "input.paste",
      ...(view.state.selection.main.empty && view.state.selection.main.head === to && { selection: { anchor: to + insert.length } }) }) });
  }
}

const filesIn = (data: DataTransfer | null) => [...(data?.files ?? [])];

/** Pasting and dropping files. Text wins when both are offered, as from a word processor. */
export const uploads = (add: AddFile): Extension => [places, EditorView.domEventHandlers({
  paste(event, view) {
    const files = filesIn(event.clipboardData);
    if (!files.length || view.state.readOnly || event.clipboardData!.getData("text/plain").trim()) return false;
    event.preventDefault();
    const { from, to } = view.state.selection.main;
    if (from !== to) view.dispatch({ changes: { from, to }, userEvent: "delete" });
    void insertFiles(view, files, from, add);
    return true;
  },
  drop(event, view) {
    const files = filesIn(event.dataTransfer);
    if (!files.length || view.state.readOnly) return false;
    event.preventDefault();
    void insertFiles(view, files, view.posAtCoords({ x: event.clientX, y: event.clientY }, false), add);
    return true;
  },
})];
