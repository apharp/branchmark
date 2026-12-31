import { VaultError } from "../errors.ts";
import { isHidden } from "./paths.ts";

/** Where files added to notes are kept. */
export const ATTACHMENTS = "_attachments";
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Files that notes may hold, by extension. Only pictures are ever shown; everything else is downloaded. */
export const FILE_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", zip: "application/zip",
  doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
};
const extension = (name: string) => /[^/]\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";
/** The media type of a file that notes may hold, or undefined for any other name. */
export const fileType = (name: string): string | undefined => (Object.hasOwn(FILE_TYPES, extension(name)) ? FILE_TYPES[extension(name)] : undefined);
export const isAttachment = (name: string) => fileType(name) !== undefined;

const starts = (bytes: Uint8Array, text: string, at = 0) => Buffer.from(bytes.subarray(at, at + text.length)).toString("latin1") === text;
/** How pictures begin, so that something else cannot pass as one. */
const SIGNS: Record<string, (bytes: Uint8Array) => boolean> = {
  "image/png": (b) => starts(b, "\x89PNG\r\n\x1a\n"), "image/jpeg": (b) => starts(b, "\xff\xd8\xff"), "image/gif": (b) => starts(b, "GIF8"),
  "image/webp": (b) => starts(b, "RIFF") && starts(b, "WEBP", 8), "image/avif": (b) => starts(b, "ftyp", 4),
  "image/svg+xml": (b) => /<svg[\s>]/i.test(Buffer.from(b.subarray(0, 64 * 1024)).toString("utf8")), "application/pdf": (b) => Buffer.from(b.subarray(0, 1024)).includes("%PDF-"),
};

/** Checks a new file, and turns the name a browser gave into one that is safe on every disk. */
export function checkFile(name: string, bytes: Uint8Array): string {
  const last = name.normalize("NFC").split(/[\\/]/).at(-1)!.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"|?*]/gu, " ").replace(/\s+/g, " ").trim();
  const type = fileType(last);
  if (!type) throw new VaultError("INVALID_INPUT", `Files of this kind cannot be added. These can: ${Object.keys(FILE_TYPES).join(", ")}.`);
  if (!bytes.length) throw new VaultError("INVALID_INPUT", "That file is empty.");
  if (bytes.length > MAX_FILE_BYTES) throw new VaultError("LIMIT_EXCEEDED", `Files over ${MAX_FILE_BYTES / 1024 / 1024} MB cannot be added.`);
  if (SIGNS[type]?.(bytes) === false) throw new VaultError("INVALID_INPUT", `The file's name says ${extension(last).toUpperCase()}, but its content does not.`);
  const end = last.slice(last.lastIndexOf("."));
  let stem = last.slice(0, -end.length).trim();
  while (isHidden(stem)) stem = stem.slice(1).trim();
  // Disks allow 255 bytes in a name. This leaves room for a number.
  while (Buffer.byteLength(stem) > 180) stem = [...stem].slice(0, -1).join("");
  return `${stem || "file"}${end}`;
}
/** The same name with a number, for when it is taken. */
export const numbered = (name: string, n: number) => (n < 2 ? name : name.replace(/(\.[^.]*)$/, ` ${n}$1`));
