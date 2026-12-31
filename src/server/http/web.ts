import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json" };
/** Scripts only from this server. Styles may be inline, because the editor adds its own. Nothing loads from other sites. */
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** Reads the built web app once, so a request can never reach any other file. Returns null for requests it does not answer. */
export async function loadWeb(folder: string) {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) {
      const file = join(entry.parentPath, entry.name);
      files.set(`/${relative(folder, file).split(sep).join("/")}`, await readFile(file));
    }
  return (request: FastifyRequest, reply: FastifyReply) => {
    const path = request.url.split("?")[0]!;
    if ((request.method !== "GET" && request.method !== "HEAD") || /^\/(api|mcp|oauth|\.well-known)(\/|$)/.test(path) && path !== "/oauth/authorize") return null;
    const file = path === "/index.html" ? undefined : files.get(path);
    if (!file && path.startsWith("/assets/")) return null;
    if (path.startsWith("/assets/")) reply.header("Cache-Control", "public, max-age=31536000, immutable"); // their names change with their content
    // Every other address is a page of the app.
    return reply.code(200).header("Content-Security-Policy", POLICY).type(TYPES[file ? extname(path) : ".html"] ?? "application/octet-stream").send(file ?? files.get("/index.html"));
  };
}
