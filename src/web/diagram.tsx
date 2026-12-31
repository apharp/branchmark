import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Dialog, IconButton } from "./ui.tsx";

interface Drawing { url: string; width: number; height: number }
const MAX_LENGTH = 20_000;
const REDRAW_MS = 400;

const watchTheme = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
};
const useTheme = () => useSyncExternalStore(watchTheme, () => document.documentElement.dataset.theme ?? "light");

let running: Promise<unknown> = Promise.resolve();
let made = 0;
/** Recent drawings, so scrolling and switching views do not draw again. */
const known = new Map<string, Drawing>();

async function render(code: string, theme: string): Promise<Drawing> {
  if (code.length > MAX_LENGTH) throw new Error(`It is longer than ${MAX_LENGTH.toLocaleString("en")} characters.`);
  const { default: mermaid } = await import("mermaid");
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(name).trim();
  mermaid.initialize({
    startOnLoad: false, securityLevel: "strict", htmlLabels: false, suppressErrorRendering: true, maxTextSize: MAX_LENGTH, maxEdges: 500, theme: "base",
    // The drawing is shown as a picture, which cannot use the app's own fonts.
    fontFamily: "system-ui, sans-serif",
    themeVariables: { darkMode: theme === "dark", background: color("--bg"), primaryColor: color("--sel"), primaryTextColor: color("--ink"), primaryBorderColor: color("--edge"),
      secondaryColor: color("--pan"), tertiaryColor: color("--hov"), lineColor: color("--mut"), textColor: color("--ink"), noteBkgColor: color("--ambg"), noteTextColor: color("--amb"), noteBorderColor: color("--amb"), fontSize: "15px", dropShadow: "none", useGradient: false },
    gantt: { useWidth: 1100 }, // the narrowest at which a month's dates do not overlap
    // What a diagram may not change about itself.
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges", "htmlLabels", "theme", "themeVariables", "themeCSS", "fontFamily", "altFontFamily", "dompurifyConfig", "logLevel", "darkMode"],
  });
  const { svg } = await mermaid.render(`diagram-${++made}`, code);
  const { default: purify } = await import("dompurify");
  const picture = purify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, RETURN_DOM_FRAGMENT: true })?.querySelector("svg");
  const [, , width, height] = (picture?.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (!picture || !width || !height) throw new Error("It is empty.");
  picture.setAttribute("width", String(width));
  picture.setAttribute("height", String(height));
  picture.style.removeProperty("max-width");
  // As a picture, a drawing cannot run scripts, load anything, or change how the app looks.
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(picture))}`, width, height };
}

function draw(code: string, theme: string): Promise<Drawing> {
  const key = `${theme}\n${code}`;
  const run = running.then(async () => {
    const drawing = known.get(key) ?? await render(code, theme);
    known.delete(key);
    known.set(key, drawing);
    if (known.size > 60) known.delete(known.keys().next().value!);
    return drawing;
  });
  running = run.catch(() => {});
  return run;
}

/** A Mermaid diagram. While its text is being changed, the last good drawing stays until the new one works. */
export function Diagram({ code, showCode }: { code: string; /** Shows the text of a diagram that cannot be drawn. */ showCode?: boolean }) {
  const theme = useTheme();
  const [drawing, setDrawing] = useState<Drawing | null>(() => known.get(`${theme}\n${code}`) ?? null);
  const [problem, setProblem] = useState("");
  const [large, setLarge] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      draw(code, theme).then((d) => { if (!stale) { setDrawing(d); setProblem(""); } },
        (error: unknown) => { if (!stale) setProblem((error instanceof Error ? error.message : String(error)).split("\n").slice(0, 6).join("\n").slice(0, 600)); });
    }, first.current ? 0 : REDRAW_MS);
    first.current = false;
    return () => { stale = true; clearTimeout(timer); };
  }, [code, theme]);
  const name = /^\s*accTitle\s*:\s*(.+)$/m.exec(code)?.[1]?.trim();
  const alt = name ? `Diagram: ${name}` : "Diagram";
  return (
    <figure className={`diagram ${problem ? "wrong" : ""}`}>
      {problem && <div className="diagram-problem" role="note"><strong>This diagram cannot be drawn</strong><pre>{problem}</pre></div>}
      {drawing && !(problem && showCode) && <img src={drawing.url} width={drawing.width} height={drawing.height} alt={alt} draggable={false} />}
      {problem && showCode && <pre><code>{code}</code></pre>}
      {!drawing && !problem && <span className="muted small">Drawing…</span>}
      {drawing && !problem && <IconButton icon="expand" label="Show larger" className="larger" onClick={() => setLarge(true)} />}
      {large && drawing && createPortal(<Viewer drawing={drawing} alt={alt} close={() => setLarge(false)} />, document.body)}
    </figure>
  );
}

function Viewer({ drawing: { url, width, height }, alt, close }: { drawing: Drawing; alt: string; close: () => void }) {
  const [zoom, setZoom] = useState<number | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const fit = () => { const a = area.current; return a ? Math.min((a.clientWidth - 32) / width, (a.clientHeight - 32) / height, 3) : 1; };
  const by = (factor: number) => setZoom((z) => Math.min(8, Math.max(.1, (z ?? fit()) * factor)));
  useEffect(() => { if (zoom === null) setZoom(fit()); }, [zoom]);
  return (
    <Dialog title={alt} onClose={close} full>
      <div className="viewer-tools">
        <button type="button" className="button" aria-label="Smaller" onClick={() => by(1 / 1.25)}>−</button>
        <span role="status" className="small muted">{Math.round((zoom ?? 1) * 100)}%</span>
        <button type="button" className="button" aria-label="Larger" onClick={() => by(1.25)}>+</button>
        <button type="button" className="button" onClick={() => setZoom(null)}>Fit</button>
      </div>
      <div ref={area} className="viewer" tabIndex={0}><img src={url} alt={alt} style={{ width: width * (zoom ?? 1) }} /></div>
    </Dialog>
  );
}
