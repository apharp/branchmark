import { useMemo, useRef, type DragEvent } from "react";
import { isInside, join, nameOf } from "./paths.ts";
import type { Item } from "./tree.tsx";

const TYPE = "application/x-branchmark-item";
const OPEN_MS = 700;
export interface Drag { source: (item: Item) => object; /** `open` runs when an item is held over the folder for a moment. */ target: (folder: string, open?: () => void) => object }

/** Moving items by dragging them onto a folder. The same moves are in every item's menu. */
export function useDrag(enabled: boolean, onDrop: (item: Item, folder: string) => void): Drag {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  return useMemo(() => {
    let item: Item | null = null;
    let timer = 0;
    const fits = (folder: string) => item !== null && join(folder, nameOf(item.path)) !== item.path && !(item.kind === "folder" && isInside(folder, item.path));
    const leave = (event: DragEvent<HTMLElement>) => { clearTimeout(timer); delete event.currentTarget.dataset.drop; };
    return {
      source: (it) => (!enabled ? {} : { draggable: true,
        onDragStart: (event: DragEvent) => { event.stopPropagation(); item = it; event.dataTransfer.setData(TYPE, it.path); event.dataTransfer.effectAllowed = "move"; },
        onDragEnd: () => { item = null; clearTimeout(timer); } }),
      target: (folder, open) => (!enabled ? {} : {
        onDragEnter: (event: DragEvent<HTMLElement>) => { if (item && open) { clearTimeout(timer); timer = window.setTimeout(open, OPEN_MS); } if (item) event.stopPropagation(); },
        onDragOver: (event: DragEvent<HTMLElement>) => {
          if (!item) return;
          event.stopPropagation();
          if (!fits(folder)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          event.currentTarget.dataset.drop = "";
        },
        onDragLeave: (event: DragEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leave(event); },
        onDrop: (event: DragEvent<HTMLElement>) => {
          leave(event);
          if (!item) return;
          event.preventDefault(); event.stopPropagation();
          if (fits(folder)) drop.current(item, folder);
          item = null;
        } }),
    };
  }, [enabled]);
}
