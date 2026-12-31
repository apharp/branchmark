import { useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { messageOf } from "./api.ts";
import { navigate } from "./paths.ts";

const SHAPES = {
  logo: <><path d="M6 20V4M6 14c0-5 11-2 11-8" /><circle cx="17" cy="5" r="2" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  theme: <><circle cx="12" cy="12" r="8" /><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor" /></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  back: <path d="M15 6l-6 6 6 6" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  down: <path d="M6 9l6 6 6-6" />,
  folder: <path d="M3 6.5h6l2 2.5h10v10H3z" />,
  newFolder: <><path d="M3 6.5h6l2 2.5h10v10H3z" /><path d="M12 11.5v5M9.5 14h5" /></>,
  note: <><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 16h4" /></>,
  newNote: <><path d="M6 3h8l4 4v14H6z" /><path d="M12 10v7M8.5 13.5h7" /></>,
  today: <><path d="M4 5.5h16v14H4zM4 10h16M8 3v4M16 3v4" /><path d="M12 14.8h.01" strokeWidth="3" /></>,
  side: <><path d="M3.5 5h17v14h-17z" /><path d="M9.5 5v14" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  dots: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  link: <path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  backlinks: <><path d="M20 4v16M4 12h11" /><path d="M11 7l5 5-5 5" /></>,
  wiki: <><path d="M8 4H4.5v16H8M16 4h3.5v16H16" /><path d="M9 12h6" /></>,
  code: <path d="M8 7l-5 5 5 5M16 7l5 5-5 5" />,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" strokeWidth="3" /></>,
  task: <><path d="M4 5h16v14H4z" /><path d="M8 12l3 3 5-6" /></>,
  file: <path d="M8 12.5l6-6a3 3 0 0 1 4.2 4.2l-8 8a5 5 0 0 1-7-7l7.5-7.5" />,
  picture: <><path d="M4 5h16v14H4z" /><circle cx="9" cy="10" r="1.5" /><path d="M5 18l5.5-5 3 3 2.5-2 4 4" /></>,
  expand: <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />,
  outline: <path d="M4 6h16M8 11h12M12 16h8" />,
  history: <><path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5" /><path d="M4 4v4.5h4.5M12 8v4.5l3 1.8" /></>,
};
export type IconName = keyof typeof SHAPES;
export const Icon = ({ name, size = 18 }: { name: IconName; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{SHAPES[name]}</svg>
);

/** A button that shows only an icon. */
export const IconButton = ({ icon, label, on, className = "", ...rest }: { icon: IconName; label: string; on?: boolean } & ComponentProps<"button">) => (
  <button type="button" aria-label={label} title={label} aria-pressed={on} className={`icon ${on ? "on" : ""} ${className}`} {...rest}><Icon name={icon} /></button>
);

/** A link inside the app. Opens in a new tab like any other link when asked to. */
export const Link = ({ href, onClick, ...rest }: ComponentProps<"a"> & { href: string }) => (
  <a href={href} onClick={(event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  }} {...rest} />
);

export function useMedia(rule: string) {
  return useSyncExternalStore((changed) => { const m = matchMedia(rule); m.addEventListener("change", changed); return () => m.removeEventListener("change", changed); }, () => matchMedia(rule).matches);
}

/** State that this browser remembers. */
export function useStored<T extends string>(key: string, initial: T): [T, (value: T) => void] {
  const [value, set] = useState<T>(() => (localStorage.getItem(`branchmark:${key}`) as T | null) ?? initial);
  return [value, (next) => { localStorage.setItem(`branchmark:${key}`, next); set(next); }];
}

export function Dialog({ title, onClose, children, wide, full }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; /** Fills the window. */ full?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return (
    <dialog ref={ref} className={`dialog ${full ? "full" : wide ? "wide" : ""}`} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dialog-body">
        <header><h2>{title}</h2><IconButton icon="close" label="Close" onClick={onClose} /></header>
        {children}
      </div>
    </dialog>
  );
}

/** A form that shows why it failed and cannot be sent twice at once. */
export function Form({ action, children, submit, busyText, cancel, danger, disabled }:
  { action: () => Promise<unknown>; children: ReactNode; submit: string; busyText?: string; cancel?: () => void; danger?: boolean; disabled?: boolean }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  return (
    <form className="form" onSubmit={async (event) => {
      event.preventDefault();
      if (busy || disabled) return;
      setBusy(true); setError("");
      try { await action(); } catch (e) { if (alive.current) setError(messageOf(e)); } finally { if (alive.current) setBusy(false); }
    }}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="buttons">
        {cancel && <button type="button" className="button" onClick={cancel}>Cancel</button>}
        <button type="submit" className={`button ${danger ? "danger" : "primary"}`} disabled={busy || disabled}>{busy ? busyText ?? "Working…" : submit}</button>
      </div>
    </form>
  );
}

export function Field({ label, hint, ...rest }: { label: string; hint?: ReactNode } & ComponentProps<"input">) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...rest} />{hint && <small id={`${id}-hint`}>{hint}</small>}</div>;
}

export interface MenuItem { label: string; go: () => void; danger?: boolean; checked?: boolean; separated?: boolean }
export interface MenuAt { items: MenuItem[]; /** The button that opened it. */ from: HTMLElement }

/** A menu under the button that opened it, or above when there is no room. */
export function Menu({ items, from, onClose }: MenuAt & { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const menu = ref.current!;
    const [b, m] = [from.getBoundingClientRect(), menu.getBoundingClientRect()];
    menu.style.left = `${Math.max(8, Math.min(b.left, innerWidth - m.width - 8))}px`;
    menu.style.top = `${b.bottom + 4 + m.height > innerHeight ? Math.max(8, b.top - m.height - 4) : b.bottom + 4}px`;
    menu.querySelector("button")?.focus();
    const outside = (e: Event) => { if (!menu.contains(e.target as Node) && !from.contains(e.target as Node)) onClose(); };
    document.addEventListener("pointerdown", outside);
    addEventListener("resize", onClose);
    return () => { document.removeEventListener("pointerdown", outside); removeEventListener("resize", onClose); };
  }, []);
  return (
    <div ref={ref} role="menu" className="menu" onKeyDown={(e) => {
      const all = [...ref.current!.querySelectorAll("button")];
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
      if (to !== undefined) { e.preventDefault(); all.at(to % all.length)?.focus(); }
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); from.focus(); }
      e.stopPropagation();
    }}>
      {items.map((item, i) => (
        <button key={i} type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.checked}
          className={`${item.danger ? "danger-text" : ""} ${item.separated ? "separated" : ""} ${item.checked ? "checked" : ""}`} onClick={() => { onClose(); item.go(); }}>{item.label}</button>
      ))}
    </div>
  );
}

const DAY = 86_400_000;
export function ago(time: string) {
  const at = new Date(time);
  const seconds = (Date.now() - at.getTime()) / 1000;
  if (seconds < 60) return "Just now";
  const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), "minute");
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);
  if (days === 0) return relative.format(-Math.floor(seconds / 3600), "hour");
  if (days < 7) return `${relative.format(-days, "day")}, ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return at.toLocaleDateString([], { day: "numeric", month: "long", ...(at.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
}
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

/** Line changes as the server or `lineDiff` writes them. */
export function Diff({ patch }: { patch: string }) {
  const lines = patch.replace(/\n$/, "").split("\n");
  if (!patch) return <p className="muted">No text changed.</p>;
  const LIMIT = 2_000;
  return (
    <div className="diff">
      {lines.slice(0, LIMIT).map((line, i) => line.startsWith("@@") ? (i > 0 && <div key={i} className="gap">⋯</div>) : line.startsWith("\\") ? null : (
        <div key={i} className={line[0] === "+" ? "add" : line[0] === "-" ? "del" : ""}><span aria-label={line[0] === "+" ? "added" : line[0] === "-" ? "removed" : undefined}>{line[0] === "-" ? "−" : line[0]}</span>{line.slice(1) || " "}</div>
      ))}
      {lines.length > LIMIT && <div className="gap">{count(lines.length - LIMIT, "more line")}</div>}
    </div>
  );
}
