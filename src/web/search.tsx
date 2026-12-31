import { useEffect, useRef, useState } from "react";
import { api, messageOf, query } from "./api.ts";
import { navigate, noteUrl, parentOf, title } from "./paths.ts";
import { Dialog, Icon } from "./ui.tsx";

interface Result { path: string; snippet: string; matches: [number, number][] }

function Snippet({ snippet, matches }: Result) {
  const parts = [];
  let at = 0;
  for (const [from, to] of matches) { parts.push(snippet.slice(at, from), <mark key={from}>{snippet.slice(from, to)}</mark>); at = to; }
  return <span className="snippet">{parts}{snippet.slice(at)}</span>;
}

export function Search({ vault, folder, close }: { vault: string; folder: string; close: () => void }) {
  const [text, setText] = useState("");
  const [here, setHere] = useState(false);
  const [found, setFound] = useState<{ results: Result[]; more: boolean } | null>(null);
  const [error, setError] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!text.trim()) { setFound(null); setError(""); return; }
    let stale = false;
    const timer = setTimeout(() => {
      api<{ results: Result[]; more: boolean }>("GET", `/vaults/${vault}/search${query({ q: text, folder: here ? folder : "", limit: 30 })}`)
        .then((r) => { if (!stale) { setFound(r); setError(""); setAt(0); } }, (e) => { if (!stale) setError(messageOf(e)); });
    }, 120);
    return () => { stale = true; clearTimeout(timer); };
  }, [vault, text, here]);
  const open = (result: Result | undefined) => { if (result) { close(); navigate(noteUrl(vault, result.path)); } };
  const reach = (n: number) => { setAt(n); list.current?.children[n]?.scrollIntoView({ block: "nearest" }); };
  const results = found?.results ?? [];
  return (
    <Dialog title="Search" onClose={close} wide>
      <div className="search-box"><Icon name="search" />
        <input autoFocus aria-label="Search notes" placeholder="Search names and text" value={text} onChange={(e) => setText(e.target.value)} role="combobox" aria-expanded={results.length > 0} aria-controls="results" aria-activedescendant={results[at] ? `result-${at}` : undefined}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); reach(Math.min(results.length - 1, at + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); reach(Math.max(0, at - 1)); }
            if (e.key === "Enter" && !e.nativeEvent.isComposing) open(results[at]);
          }} />
      </div>
      {folder && <label className="check"><input type="checkbox" checked={here} onChange={(e) => setHere(e.target.checked)} /> Only in “{folder}”</label>}
      <div ref={list} id="results" role="listbox" aria-label="Results" className="results">
        {results.map((r, i) => (
          <div key={r.path} id={`result-${i}`} role="option" aria-selected={i === at} className="result" onClick={() => open(r)} onMouseMove={() => { if (at !== i) setAt(i); }}>
            <strong>{title(r.path)}</strong><small>{parentOf(r.path) || "Top of the vault"}</small><Snippet {...r} />
          </div>
        ))}
      </div>
      <p className="muted" role="status">{error || (!text.trim() ? "Type to search every note. Put words in quotes to find them together." : found && !results.length ? "No notes match. Try a shorter word." : found?.more ? "Showing the best 30. Add a word to narrow it down." : "")}</p>
    </Dialog>
  );
}
