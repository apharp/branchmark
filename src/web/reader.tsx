import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { parse } from "yaml";
import { Diagram } from "./diagram.tsx";
import { readWiki } from "../shared/wiki.ts";
import { isPicture, relativeLink } from "./files.ts";
import { cleanTag } from "../shared/tags.ts";
import { WikiLink, useLink } from "./links.tsx";
import { remarkWiki } from "./wiki.ts";
import { namedBy, placeOf, slugger } from "./headings.ts";
import { destination, tagUrl } from "./paths.ts";
import { Link } from "./ui.tsx";

interface HtmlNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HtmlNode[]; position?: { start: { line: number } } }
const textOf = (node: HtmlNode): string => node.value ?? node.children?.map(textOf).join("") ?? "";

const flat = (node: HtmlNode): HtmlNode[] => (node.children ?? []).flatMap((c) => (c.tagName === "hash-tag" ? c.children ?? [] : [{ ...c, ...(c.children && { children: flat(c) }) }]));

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
      // A link cannot hold another one, so a tag inside a link is only text.
      if (node.tagName === "a") node.children = flat(node);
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

const WHOLE = /^\[\[((?:(?!\[\[|\]\]).)+)\]\]$/;
/** The block of settings at the top of a note. */
export function Properties({ vault, text, link }: { vault: string; text: string; /** Draws a value that is a link to a note. */ link: (inner: string) => ReactNode }) {
  const yaml = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  if (!yaml) return null;
  let entries: [string, unknown][] | null = null;
  try { const value: unknown = parse(yaml, { logLevel: "silent" }); if (value && typeof value === "object" && !Array.isArray(value)) entries = Object.entries(value); } catch { /* show it as written */ }
  if (!entries) return <pre><code>{yaml}</code></pre>;
  const draw = (value: unknown): ReactNode => {
    if (Array.isArray(value) && value.some((v) => typeof v === "string" && WHOLE.test(v))) return value.map((v, i) => <Fragment key={i}>{i > 0 && ", "}{draw(v)}</Fragment>);
    const inner = typeof value === "string" ? WHOLE.exec(value)?.[1] : undefined;
    return inner === undefined ? show(value) : link(inner);
  };
  const show = (value: unknown): string => (Array.isArray(value) ? value.map(show).join(", ") : value instanceof Date ? value.toISOString().slice(0, 10) : value && typeof value === "object" ? JSON.stringify(value) : String(value ?? ""));
  const tagsIn = (value: unknown) => [value].flat().filter((t) => typeof t === "string" || typeof t === "number").flatMap((t) => String(t).split(/[\s,]+/)).map(cleanTag).filter(Boolean)
    .map((tag, i) => <Fragment key={i}>{i > 0 && ", "}<Link href={tagUrl(vault, tag)}>{tag}</Link></Fragment>);
  return <dl className="properties">{entries.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{/^tags?$/i.test(key) ? tagsIn(value) : draw(value)}</dd></div>)}</dl>;
}

function scrollToHeading(top: HTMLElement | null, hash: string, text: string) {
  const id = namedBy(hash);
  let target = top && [...top.querySelectorAll("[id]")].find((e) => e.id === `h-${id}` || e.id.toLowerCase() === id);
  const place = !target && placeOf(text, hash);
  if (place) target = place.heading !== null ? top!.querySelectorAll(":is(h1,h2,h3,h4,h5,h6)")[place.heading] : [...top!.querySelectorAll<HTMLElement>(":scope > [data-line]")].findLast((b) => Number(b.dataset.line) <= place.line);
  target?.scrollIntoView({ block: "start" });
}

/** A picture from the vault. One on another site is only named, because loading it would tell that site what is being read. */
export function Picture({ vault, path, src, alt, title, width }: { vault: string; path: string; src: string; alt: string; title?: string; width?: number }) {
  const [missing, setMissing] = useState(false);
  const to = destination(vault, path, src);
  useEffect(() => setMissing(false), [to?.url]);
  if (to?.kind === "web") return <span className="picture">Picture on another site: <a href={src} target="_blank" rel="noopener noreferrer">{alt || src}</a></span>;
  if (to?.kind !== "file" || !isPicture(to.path)) return <span className="picture">Picture: {alt || src || "no description"}</span>;
  if (missing) return <span className="picture">Picture not found: {alt || to.path}</span>;
  return <img className="shown" src={to.url} alt={alt} title={title} width={width} loading="lazy" draggable={false} onError={() => setMissing(true)} />;
}

/** A picture written as `![[name.png]]`, or with a width as `![[name.png|300]]`. */
export function WikiPicture({ vault, path, inner }: { vault: string; path: string; inner: string }) {
  const { target, label } = readWiki(inner);
  const found = useLink(vault, path, target);
  const width = /^(\d{1,5})(x\d+)?$/.exec(label ?? "")?.[1];
  if (found === undefined) return <span className="picture">{target}</span>;
  if (found === null) return <span className="picture">Picture not found: {target}</span>;
  return <Picture vault={vault} path={path} src={relativeLink(path, found)} alt={width || !label ? target : label} width={width ? Number(width) : undefined} />;
}

/** Markdown as finished text. HTML in notes is shown as text and never run, and nothing is loaded from other sites. */
export const Markdown = memo(function Markdown({ vault, path, text, onHash, onMissing }: { vault: string; path: string; text: string; /** Goes to a heading in this note. */ onHash: (hash: string) => void; /** A link to a note that is not there was used. */ onMissing: (inner: string) => void }) {
  const go = useRef({ onHash, onMissing });
  go.current = { onHash, onMissing };
  const components = useMemo(() => ({
    "wiki-link"({ node }: { node?: unknown }) {
      const { inner, embed } = (node as HtmlNode).properties as { inner: string; embed: boolean };
      if (embed && isPicture(readWiki(inner).target)) return <WikiPicture vault={vault} path={path} inner={inner} />;
      return <WikiLink vault={vault} path={path} inner={inner} onHash={(hash) => go.current.onHash(hash)} onMissing={(it) => go.current.onMissing(it)} />;
    },
    "hash-tag"({ node }: { node?: unknown }) { const { tag } = (node as HtmlNode).properties as { tag: string }; return <Link className="tag" href={tagUrl(vault, cleanTag(tag))}>#{tag}</Link>; },
    a({ href = "", children }) {
      const to = destination(vault, path, href);
      if (!to) return <span className="dead" title="This cannot be opened from here">{children}</span>;
      if (to.kind === "web" || to.kind === "file") return <a href={to.url} target="_blank" rel="noopener noreferrer">{children}</a>;
      return <Link href={to.url} onClick={() => { if (to.path === path) go.current.onHash(to.hash); }}>{children}</Link>;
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
  }) as Components, [vault, path]);
  return <ReactMarkdown remarkPlugins={[remarkGfm, remarkFrontmatter, remarkWiki]} rehypePlugins={[prepare]} components={components}>{text}</ReactMarkdown>;
});

/** A whole note for reading. */
export const Reader = memo(function Reader({ vault, path, text, hash, onMissing }: { vault: string; path: string; text: string; hash: string; onMissing: (inner: string) => void }) {
  const ref = useRef<HTMLElement>(null);
  const onHash = (to: string) => scrollToHeading(ref.current, to, text);
  useEffect(() => { if (hash) scrollToHeading(ref.current, hash, text); }, [hash, path]);
  return (
    <article ref={ref} className="prose">
      <Properties vault={vault} text={text} link={(inner) => <WikiLink vault={vault} path={path} inner={inner} onHash={onHash} onMissing={onMissing} />} />
      <Markdown vault={vault} path={path} text={text} onHash={onHash} onMissing={onMissing} />
    </article>
  );
});
