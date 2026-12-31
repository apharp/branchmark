import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Listing } from "./api.ts";
import type { Drag } from "./drag.ts";
import { ancestors, folderUrl, isInside, join, halves, nameOf, navigate, noteUrl, parentOf, title } from "./paths.ts";
import { Icon } from "./ui.tsx";

export interface Item { path: string; kind: "folder" | "note" | /** A picture or another attachment. */ "file" }
interface Row extends Item { depth: number; open: boolean }

/** A name that is cut in the middle when it does not fit, so that names that differ only at the end can be told apart. */
function ShortName({ name }: { name: string }) {
  const [start, end] = halves(name);
  return <span className="short" dir="auto"><span>{start}</span>{end && <span>{end}</span>}</span>;
}

/** The folder tree. The arrow turns a folder open or shut; its name goes there. Follows the usual keys for trees. */
export function Tree({ vault, listings, open, toggle, current, onMenu, phone, drag, drafts }: {
  vault: string; listings: Map<string, Listing>; open: Set<string>; toggle: (path: string, open: boolean) => void;
  current: Item | null; onMenu: (item: Item, from: HTMLElement) => void; phone: boolean; drag: Drag; /** Notes with text that is not saved. */ drafts: string[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const all: Row[] = [];
    const visit = (folder: string, depth: number) => {
      const found = listings.get(folder);
      for (const name of found?.folders ?? []) {
        const path = join(folder, name);
        all.push({ path, kind: "folder", depth, open: open.has(path) });
        if (open.has(path)) visit(path, depth + 1);
      }
      for (const name of found?.notes ?? []) all.push({ path: join(folder, name), kind: "note", depth, open: false });
    };
    visit("", 0);
    return all;
  }, [listings, open]);
  const [focus, setFocus] = useState("");
  const key = (item: Item) => `${item.kind}:${item.path}`;
  const tabStop = rows.find((r) => key(r) === focus) ?? rows.find((r) => current && key(r) === key(current)) ?? rows[0];
  const go = (item: Item) => navigate(item.kind === "folder" ? folderUrl(vault, item.path) : noteUrl(vault, item.path));
  const above = current ? ancestors(current.path) : [];
  const step = phone ? 14 : 10;

  const onKeyDown = (event: KeyboardEvent, row: Row, i: number) => {
    if (event.target !== event.currentTarget) return;
    const reach = (n: number) => {
      const to = rows[Math.max(0, Math.min(rows.length - 1, n))];
      if (to) { setFocus(key(to)); ref.current!.querySelectorAll<HTMLElement>("[role=treeitem]")[rows.indexOf(to)]?.focus(); }
    };
    const actions: Record<string, () => void> = {
      ArrowDown: () => reach(i + 1), ArrowUp: () => reach(i - 1), Home: () => reach(0), End: () => reach(rows.length - 1),
      ArrowRight: () => { if (row.kind === "folder") row.open ? reach(i + 1) : toggle(row.path, true); },
      ArrowLeft: () => { if (row.open) toggle(row.path, false); else { const p = ancestors(row.path).at(-1); const n = rows.findIndex((r) => r.kind === "folder" && r.path === p); if (n >= 0) reach(n); } },
      Enter: () => go(row), " ": () => go(row),
      ContextMenu: () => onMenu(row, event.currentTarget as HTMLElement),
    };
    const action = event.key === "F10" && event.shiftKey ? actions.ContextMenu : event.metaKey || event.ctrlKey || event.altKey ? undefined : actions[event.key];
    if (action) { event.preventDefault(); action(); }
    else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) { // jump to a name by its first letter
      const n = [...rows.slice(i + 1), ...rows.slice(0, i + 1)].find((r) => nameOf(r.path).toLowerCase().startsWith(event.key.toLowerCase()));
      if (n) reach(rows.indexOf(n));
    }
  };

  return (
    <div ref={ref} role="tree" aria-label="Files" className="tree" {...drag.target("")}>
      {rows.map((row, i) => {
        const here = current !== null && key(row) === key(current);
        // A closed folder answers for the notes inside it.
        const unsaved = drafts.some((d) => (row.kind === "note" ? d === row.path : !row.open && isInside(d, row.path)));
        const name = row.kind === "folder" ? nameOf(row.path) : title(row.path);
        return (
          <div key={key(row)} {...drag.source({ path: row.path, kind: row.kind })} {...(row.kind === "folder" ? drag.target(row.path, () => { if (!row.open) toggle(row.path, true); }) : drag.target(parentOf(row.path)))} role="treeitem" aria-level={row.depth + 1} aria-expanded={row.kind === "folder" ? row.open : undefined} aria-selected={here} aria-label={name}
            tabIndex={row === tabStop ? 0 : -1} className={`row ${row.kind} ${here ? "here" : row.kind === "folder" && above.includes(row.path) ? "above" : ""}`}
            style={{ paddingLeft: row.depth * step + (row.kind === "folder" ? 0 : phone ? 40 : 24) }}
            onKeyDown={(e) => onKeyDown(e, row, i)} onFocus={() => setFocus(key(row))} onContextMenu={(e) => { e.preventDefault(); onMenu(row, e.currentTarget); }}>
            {Array.from({ length: row.depth }, (_, d) => <span key={d} className="guide" style={{ left: d * step + (phone ? 20 : 12) }} />)}
            {row.kind === "folder" && <button type="button" tabIndex={-1} className="chevron" aria-label={`${row.open ? "Close" : "Open"} ${name}`} onClick={() => toggle(row.path, !row.open)}><Icon name="chevron" size={14} /></button>}
            <button type="button" tabIndex={-1} className="name" title={name} onClick={() => go(row)}><Icon name={row.kind} size={16} /><ShortName name={name} />{unsaved && <span className="unsaved" role="img" aria-label="Not saved" title="Not saved" />}</button>
            <button type="button" tabIndex={-1} className="dots" aria-label={`Actions for ${name}`} onClick={(e) => onMenu(row, e.currentTarget)}><Icon name="dots" size={16} /></button>
          </div>
        );
      })}
    </div>
  );
}
