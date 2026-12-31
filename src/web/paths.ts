import { useSyncExternalStore } from "react";
import { isAttachment } from "./files.ts";

export const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const join = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);
/** How a note's name is shown: without `.md`. */
export const title = (path: string) => nameOf(path).replace(/\.md$/i, "");
/** A name in two parts. The second is its last few characters, which stay in sight when the name is cut. Short names stay whole. */
export function halves(name: string, keep = 8): [string, string] {
  const letters = [...new Intl.Segmenter().segment(name)].map((s) => s.segment);
  return letters.length <= keep * 2 ? [name, ""] : [letters.slice(0, -keep).join(""), letters.slice(-keep).join("")];
}
export const ancestors = (path: string) => path.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"));
export const isInside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** Where a link in a note leads: another item in the vault, or null when it points elsewhere or outside. */
export function resolveLink(from: string, href: string): { path: string; hash: string } | null {
  if (/^([a-z][a-z0-9+.-]*:|\/)/i.test(href)) return null;
  const [, raw = "", hash = ""] = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(href) ?? [];
  let path = raw;
  try { path = decodeURIComponent(raw); } catch { /* keep it as written */ }
  if (!path) return { path: from, hash };
  const parts = parentOf(from).split("/").filter(Boolean);
  for (const part of path.split("/")) {
    if (part === "..") { if (!parts.length) return null; parts.pop(); }
    else if (part && part !== ".") parts.push(part);
  }
  return { path: parts.join("/"), hash };
}

// Addresses. A folder's ends with a slash, so a folder and a note can never be confused.
const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export const noteUrl = (vault: string, path: string) => `/v/${vault}/${encode(path)}`;
export const folderUrl = (vault: string, path: string) => `/v/${vault}/${path ? `${encode(path)}/` : ""}`;

export const fileUrl = (vault: string, path: string) => `/api/vaults/${vault}/attachments?${new URLSearchParams({ path })}`;

/** Where a link in a note goes, or null when it leads outside the vault or to something that cannot be opened. */
export function destination(vault: string, from: string, href: string): { kind: "note" | "folder" | "file" | "web"; url: string; path: string; hash: string } | null {
  const inside = resolveLink(from, href);
  if (!inside) return /^(https?|mailto):/i.test(href) ? { kind: "web", url: href, path: "", hash: "" } : null;
  const { path, hash } = inside;
  if (/\.md$/i.test(path)) return { kind: "note", url: noteUrl(vault, path) + (hash && `#${hash}`), path, hash };
  if (href.replace(/[?#].*$/, "").endsWith("/") || !/\.[^./]+$/.test(path)) return { kind: "folder", url: folderUrl(vault, path), path, hash };
  return isAttachment(path) ? { kind: "file", url: fileUrl(vault, path), path, hash } : null;
}

export const settingsUrl = (vault: string, section = "") => `/settings/${vault}${section && `/${section}`}`;

/** The page of one tag, or of all of them. */
export const tagUrl = (vault: string, tag = "") => `/tags/${vault}${tag && `/${encode(tag)}`}`;

export type Route =
  | { page: "folder" | "note"; vault: string; path: string }
  | { page: "trash" | "outside" | "recent" | "links"; vault: string }
  | { page: "tags"; vault: string; tag: string }
  | { page: "settings"; vault: string; section: string }
  | { page: "new" } | { page: "connect" } | { page: "home" };

export function parseRoute(pathname: string): Route {
  if (pathname === "/new") return { page: "new" };
  if (pathname === "/oauth/authorize") return { page: "connect" };
  const [, page, vault, rest = ""] = /^\/(v|trash|outside|recent|links|tags|settings)\/([^/]+)(?:\/(.*))?$/.exec(pathname) ?? [];
  if (!page || !vault) return { page: "home" };
  if (page === "settings") return { page, vault, section: rest };
  if (page === "tags") { try { return { page, vault, tag: rest.split("/").map(decodeURIComponent).join("/") }; } catch { return { page, vault, tag: "" }; } }
  if (page !== "v") return { page: page as "trash", vault };
  try {
    const path = rest.split("/").map(decodeURIComponent).join("/");
    return path === "" || path.endsWith("/") ? { page: "folder", vault, path: path.replace(/\/$/, "") } : { page: "note", vault, path };
  } catch { return { page: "folder", vault, path: "" }; }
}

const moved = new EventTarget();
export function navigate(url: string, { replace = false } = {}) {
  if (url === location.pathname + location.hash) return;
  history[replace ? "replaceState" : "pushState"](null, "", url);
  moved.dispatchEvent(new Event("moved"));
}
const watch = (changed: () => void) => {
  moved.addEventListener("moved", changed); window.addEventListener("popstate", changed);
  return () => { moved.removeEventListener("moved", changed); window.removeEventListener("popstate", changed); };
};
export const usePathname = () => useSyncExternalStore(watch, () => location.pathname);
export const useHash = () => useSyncExternalStore(watch, () => location.hash.slice(1));
