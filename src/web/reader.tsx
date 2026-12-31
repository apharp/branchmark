import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { parse } from "yaml";
import { Diagram } from "./diagram.tsx";
import { isPicture } from "./files.ts";
import { namedBy, slugger } from "./headings.ts";
import { destination } from "./paths.ts";
import { Link } from "./ui.tsx";

interface HtmlNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HtmlNode[]; position?: { start: { line: number } } }
const textOf = (node: HtmlNode): string => node.value ?? node.children?.map(textOf).join("") ?? "";

/** Prepares the page: ids that links use for headings, source lines for keeping one's place, and finished tasks. */
function prepare() {
  return (tree: HtmlNode) => {
    const slug = slugger();
    const visit = (node: HtmlNode) => {
      // The prefix keeps notes from naming parts of the app.
      if (/^h[1-6]$/.test(node.tagName ?? "") && !node.properties?.id) node.properties = { ...node.properties, id: `h-${slug(textOf(node))}` };
      if (node.tagName === "li" && node.children?.some((c) => (c.tagName === "input" ? c : c.tagName === "p" ? c.children?.[0] : undefined)?.properties?.checked)) {
        const own = (c: HtmlNode) => !/^(ul|ol|input|p|pre|div)$/.test(c.tagName ?? "") && !(c.type === "text" && !c.value?.trim());
        const finish = (all: HtmlNode[]): HtmlNode[] => all.map((c) => (c.tagName === "p" ? { ...c, children: finish(c.children ?? []) } : own(c) ? { type: "element", tagName: "span", properties: { className: ["done"] }, children: [c] } : c));
        node.children = finish(node.children);
      }
      node.children?.forEach(visit);
    };
    visit(tree);
    for (const node of tree.children ?? []) if (node.tagName && node.position) node.properties = { ...node.properties, "data-line": node.position.start.line };
  };
}

/** A code block, coloured once its language has loaded. */
function Code({ code, language }: { code: string; language: string }) {
  const [parts, setParts] = useState<ReactNode[] | null>(null);
  useEffect(() => {
    setParts(null);
    const found = code.length < 100_000 && language ? LanguageDescription.matchLanguageName(languages, language, false) : null;
    let stop = false;
    found?.load().then(({ language: { parser } }) => {
      if (stop) return;
      const out: ReactNode[] = [];
      highlightCode(code, parser.parse(code), classHighlighter, (text, classes) => out.push(classes ? <span key={out.length} className={classes}>{text}</span> : text), () => out.push("\n"));
      setParts(out);
    }).catch(() => {}); // plain text is fine
    return () => { stop = true; };
  }, [code, language]);
  return <pre tabIndex={0}><code>{parts ?? code}</code></pre>;
}

/** The block of settings at the top of a note. */
export function Properties({ text }: { text: string }) {
  const yaml = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  if (!yaml) return null;
  let entries: [string, unknown][] | null = null;
  try { const value: unknown = parse(yaml, { logLevel: "silent" }); if (value && typeof value === "object" && !Array.isArray(value)) entries = Object.entries(value); } catch { /* show it as written */ }
  if (!entries) return <pre><code>{yaml}</code></pre>;
  const show = (value: unknown): string => (Array.isArray(value) ? value.map(show).join(", ") : value instanceof Date ? value.toISOString().slice(0, 10) : value && typeof value === "object" ? JSON.stringify(value) : String(value ?? ""));
  return <dl className="properties">{entries.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{show(value)}</dd></div>)}</dl>;
}

function scrollToHeading(top: HTMLElement | null, hash: string) {
  const id = namedBy(hash);
  const target = top && [...top.querySelectorAll("[id]")].find((e) => e.id === `h-${id}` || e.id.toLowerCase() === id);
  target?.scrollIntoView({ block: "start" });
}

/** A picture from the vault. One on another site is only named, because loading it would tell that site what is being read. */
export function Picture({ vault, path, src, alt, title }: { vault: string; path: string; src: string; alt: string; title?: string }) {
  const [missing, setMissing] = useState(false);
  const to = destination(vault, path, src);
  useEffect(() => setMissing(false), [to?.url]);
  if (to?.kind === "web") return <span className="picture">Picture on another site: <a href={src} target="_blank" rel="noopener noreferrer">{alt || src}</a></span>;
  if (to?.kind !== "file" || !isPicture(to.path)) return <span className="picture">Picture: {alt || src || "no description"}</span>;
  if (missing) return <span className="picture">Picture not found: {alt || to.path}</span>;
  return <img className="shown" src={to.url} alt={alt} title={title} loading="lazy" draggable={false} onError={() => setMissing(true)} />;
}

/** Markdown as finished text. HTML in notes is shown as text and never run, and nothing is loaded from other sites. */
export const Markdown = memo(function Markdown({ vault, path, text, onHash }: { vault: string; path: string; text: string; /** Goes to a heading in this note. */ onHash: (hash: string) => void }) {
  const go = useRef(onHash);
  go.current = onHash;
  const components = useMemo((): Components => ({
    a({ href = "", children }) {
      const to = destination(vault, path, href);
      if (!to) return <span className="dead" title="This cannot be opened from here">{children}</span>;
      if (to.kind === "web" || to.kind === "file") return <a href={to.url} target="_blank" rel="noopener noreferrer">{children}</a>;
      return <Link href={to.url} onClick={() => { if (to.path === path) go.current(to.hash); }}>{children}</Link>;
    },
    img: ({ src, alt, title }) => <Picture vault={vault} path={path} src={typeof src === "string" ? src : ""} alt={alt ?? ""} title={title} />,
    pre({ node }) {
      const element = node as HtmlNode | undefined;
      const code = element?.children?.[0];
      const names = (code?.properties?.className as string[] | undefined) ?? [];
      const language = names.find((c) => c.startsWith("language-"))?.slice(9) ?? "";
      const text = code ? textOf(code).replace(/\n$/, "") : "";
      return <div data-line={element?.properties?.["data-line"] as number | undefined}>{language.toLowerCase() === "mermaid" ? <Diagram code={text} showCode /> : <Code code={text} language={language} />}</div>;
    },
    table: ({ children, node }) => <div className="table" tabIndex={0} data-line={(node as HtmlNode | undefined)?.properties?.["data-line"] as number | undefined}><table>{children}</table></div>,
  }), [vault, path]);
  return <ReactMarkdown remarkPlugins={[remarkGfm, remarkFrontmatter]} rehypePlugins={[prepare]} components={components}>{text}</ReactMarkdown>;
});

/** A whole note for reading. */
export const Reader = memo(function Reader({ vault, path, text, hash }: { vault: string; path: string; text: string; hash: string }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { if (hash) scrollToHeading(ref.current, hash); }, [hash, path]);
  return (
    <article ref={ref} className="prose">
      <Properties text={text} />
      <Markdown vault={vault} path={path} text={text} onHash={(to) => scrollToHeading(ref.current, to)} />
    </article>
  );
});
