import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { parse } from "yaml";
import { folderUrl, noteUrl, resolveLink } from "./paths.ts";
import { Link } from "./ui.tsx";

interface HtmlNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HtmlNode[] }
const textOf = (node: HtmlNode): string => node.value ?? node.children?.map(textOf).join("") ?? "";

/** Gives headings the ids that links such as `Note.md#some-heading` use. The prefix keeps notes from naming parts of the app. */
function headingIds() {
  return (tree: HtmlNode) => {
    const used = new Map<string, number>();
    const visit = (node: HtmlNode) => {
      if (/^h[1-6]$/.test(node.tagName ?? "") && !node.properties?.id) {
        const slug = textOf(node).toLowerCase().trim().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replaceAll(" ", "-");
        const n = used.get(slug) ?? 0;
        used.set(slug, n + 1);
        node.properties = { ...node.properties, id: `h-${slug}${n ? `-${n}` : ""}` };
      }
      node.children?.forEach(visit);
    };
    visit(tree);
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
function Properties({ text }: { text: string }) {
  const yaml = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  if (!yaml) return null;
  let entries: [string, unknown][] | null = null;
  try { const value: unknown = parse(yaml, { logLevel: "silent" }); if (value && typeof value === "object" && !Array.isArray(value)) entries = Object.entries(value); } catch { /* show it as written */ }
  if (!entries) return <pre><code>{yaml}</code></pre>;
  const show = (value: unknown): string => (Array.isArray(value) ? value.map(show).join(", ") : value instanceof Date ? value.toISOString().slice(0, 10) : value && typeof value === "object" ? JSON.stringify(value) : String(value ?? ""));
  return <dl className="properties">{entries.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{show(value)}</dd></div>)}</dl>;
}

function scrollToHeading(top: HTMLElement | null, hash: string) {
  let id = hash;
  try { id = decodeURIComponent(hash); } catch { /* as written */ }
  const target = top && [...top.querySelectorAll("[id]")].find((e) => e.id === `h-${id.toLowerCase()}` || e.id === id);
  target?.scrollIntoView({ block: "start" });
}

/** A note as finished text. HTML in notes is shown as text and never run, and nothing is loaded from other sites. */
export const Reader = memo(function Reader({ vault, path, text, hash }: { vault: string; path: string; text: string; hash: string }) {
  const ref = useRef<HTMLElement>(null);
  const components = useMemo((): Components => ({
    a({ href = "", children }) {
      const inside = resolveLink(path, href);
      if (!inside) return /^(https?|mailto):/i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span className="dead" title="This link leads outside the vault">{children}</span>;
      const end = inside.hash ? `#${inside.hash}` : "";
      if (inside.path === path) return <Link href={noteUrl(vault, path) + end} onClick={() => scrollToHeading(ref.current, inside.hash)}>{children}</Link>;
      if (/\.md$/i.test(inside.path)) return <Link href={noteUrl(vault, inside.path) + end}>{children}</Link>;
      if (href.replace(/[?#].*$/, "").endsWith("/") || !/\.[^./]+$/.test(inside.path)) return <Link href={folderUrl(vault, inside.path)}>{children}</Link>;
      return <span className="dead" title={`${inside.path} is not a note, so it cannot be opened here yet`}>{children}</span>;
    },
    img: ({ src, alt }) => <span className="picture">Picture: {alt || (typeof src === "string" && src) || "no description"}</span>,
    pre({ node }) {
      const code = (node as HtmlNode | undefined)?.children?.[0];
      const names = (code?.properties?.className as string[] | undefined) ?? [];
      return <Code code={code ? textOf(code).replace(/\n$/, "") : ""} language={names.find((c) => c.startsWith("language-"))?.slice(9) ?? ""} />;
    },
    table: ({ children }) => <div className="table" tabIndex={0}><table>{children}</table></div>,
  }), [vault, path]);
  useEffect(() => { if (hash) scrollToHeading(ref.current, hash); }, [hash, path]);
  return (
    <article ref={ref} className="prose">
      <Properties text={text} />
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkFrontmatter]} rehypePlugins={[headingIds]} components={components}>{text}</ReactMarkdown>
    </article>
  );
});
