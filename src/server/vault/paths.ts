import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { VaultError } from "../errors.ts";
import { isAttachment } from "./files.ts";

/** A "file" is a picture or another attachment. */
export type Kind = "note" | "folder" | "file";
export interface Located {
  file: string;
  exists: boolean;
  /** An existing item on the way whose name differs only by capitals or accents. */
  clash: string | null;
}

/** Names that some disks treat as the same name. */
export const fold = (name: string) => name.normalize("NFC").toLowerCase().normalize("NFC");
export const isNote = (name: string) => /\.md$/i.test(name);
export const isHidden = (name: string) => name.startsWith(".");

export function checkPath(path: string, kind: Kind) {
  const segments = path.split("/");
  if (!path || path.includes("\0") || path.includes("\\") || !path.isWellFormed() || (kind === "note" && !isNote(path)) || (kind === "file" && !isAttachment(path)) ||
    segments.some((s) => s === "" || isHidden(s)))
    throw new VaultError("PATH_INVALID", `That is not a valid ${kind} path.`);
  return segments;
}

/** Validates a vault-relative path, matches names exactly, and refuses symlinks anywhere along it. */
export async function locate(root: string, path: string, kind: Kind): Promise<Located> {
  const segments = checkPath(path, kind);
  const file = join(root, ...segments);
  let current = root;
  for (const [i, segment] of segments.entries()) {
    const names = await readdir(current);
    if (!names.includes(segment)) {
      const clash = names.find((n) => fold(n) === fold(segment));
      return { file, exists: false, clash: clash === undefined ? null : [...segments.slice(0, i), clash].join("/") };
    }
    current = join(current, segment);
    const stat = await lstat(current);
    const wantFile = i === segments.length - 1 && kind !== "folder";
    if (wantFile ? !stat.isFile() : !stat.isDirectory())
      throw new VaultError("PATH_INVALID", "The path crosses a link or is the wrong kind of item.");
  }
  return { file, exists: true, clash: null };
}
