import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { VaultError } from "../errors.ts";
import { fileType } from "../vault/files.ts";

/** An SVG opened on its own is a page that could run scripts, so nothing in a file may run, load or reach the app. */
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";

/** Sends a file from a vault. Pictures are shown, and anything else is downloaded. */
export async function sendAttachment(request: FastifyRequest, reply: FastifyReply, file: string) {
  const type = fileType(file)!;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT" || error.code === "ELOOP" ? new VaultError("NOT_FOUND", "There is no file at that path.") : error;
  });
  let sent = false;
  try {
    const { size, mtimeNs, ino } = await handle.stat({ bigint: true });
    const tag = `"${[ino, size, mtimeNs].map((n) => n.toString(36)).join("-")}"`;
    reply.headers({ "Cache-Control": "private, no-cache", ETag: tag, "Content-Security-Policy": POLICY, "Cross-Origin-Resource-Policy": "same-origin" });
    if (request.headers["if-none-match"] === tag) return reply.code(304).send();
    const name = encodeURIComponent(basename(file)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    sent = true;
    return reply.type(type).headers({ "Content-Length": String(size), "Content-Disposition": `${type.startsWith("image/") ? "inline" : "attachment"}; filename*=UTF-8''${name}` })
      .send(handle.createReadStream()); // closes the file when it ends
  } finally { if (!sent) await handle.close(); }
}
