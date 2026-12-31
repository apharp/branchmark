import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useStored } from "./ui.tsx";

const LEAST = 180;
const STEP = 16;
/** At most half the window, so that the note keeps its room. */
const most = () => Math.max(LEAST, Math.min(640, Math.floor(innerWidth / 2)));

/** The left column. Its right edge can be dragged, or moved with the arrow keys; a double click brings the usual width back. This browser remembers it. */
export function Side({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [stored, store] = useStored<string>("side-width", "");
  const chosen = Number(stored) || null;
  const [now, setNow] = useState({ width: chosen ?? LEAST, most: most() });
  const grip = useRef<number | null>(null);
  const width = () => ref.current!.getBoundingClientRect().width;
  const resize = (to: number) => store(String(Math.round(Math.max(LEAST, Math.min(most(), to)))));

  useEffect(() => {
    const measure = () => setNow({ width: Math.round(width()), most: most() });
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [stored]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const to = { ArrowLeft: () => width() - STEP, ArrowRight: () => width() + STEP, Home: () => LEAST, End: most }[event.key];
    if (to) { event.preventDefault(); resize(to()); }
  };
  const release = () => { grip.current = null; };

  return (
    <div ref={ref} id="side" className="side" style={chosen ? { width: `clamp(${LEAST}px, ${chosen}px, 50vw)` } : undefined}>
      {children}
      <div className="edge" role="separator" aria-orientation="vertical" aria-label="Width of the file list" aria-controls="side" aria-valuemin={LEAST} aria-valuemax={now.most} aria-valuenow={now.width}
        tabIndex={0} title="Drag to resize. Double-click for the usual width." onKeyDown={onKeyDown} onDoubleClick={() => store("")}
        onPointerDown={(e: PointerEvent<HTMLElement>) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); grip.current = width() - e.clientX; }}
        onPointerMove={(e) => { if (grip.current !== null) resize(e.clientX + grip.current); }} onPointerUp={release} onPointerCancel={release} />
    </div>
  );
}
