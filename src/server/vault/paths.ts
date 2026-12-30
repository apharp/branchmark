import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { VaultError } from "../errors.ts";

/** Validates a vault-relative path and refuses symlinks anywhere along it. */
export async function resolveNotePath(root: string, path: string): Promise<string> {
  const segments = path.split("/");
  const bad =
    !path || path.includes("\0") || path.includes("\\") || !path.isWellFormed() || !/\.md$/i.test(path) ||
    segments.some((s) => s === "" || s === "." || s === ".." || s.startsWith("."));
  if (bad) throw new VaultError("PATH_INVALID", "That is not a valid note path.");
  let current = root;
  for (const [i, segment] of segments.entries()) {
    current = join(current, segment);
    const stat = await lstat(current).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      if (e.code === "ENOTDIR") throw new VaultError("PATH_INVALID", "A note cannot contain other notes.");
      throw e;
    });
    if (!stat) break;
    const last = i === segments.length - 1;
    if (last ? !stat.isFile() : !stat.isDirectory())
      throw new VaultError("PATH_INVALID", "The path crosses a link or is the wrong kind of item.");
  }
  return join(root, ...segments);
}
