/** Files the server keeps next to notes. A test checks that this list and the server's agree. */
export const PICTURES = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"];
export const OTHER_FILES = ["pdf", "txt", "csv", "json", "zip", "doc", "xls", "ppt", "docx", "xlsx", "pptx", "mp3", "m4a", "wav", "ogg", "mp4", "mov", "webm"];
const has = (list: string[]) => (path: string) => list.includes(/[^/]\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "");
export const isPicture = has(PICTURES);
export const isAttachment = has([...PICTURES, ...OTHER_FILES]);

/** Characters that would end a Markdown link early, or mean something else in an address. */
const special = (text: string) => text.replace(/[\s%?#()<>[\]\\*_`]/g, (c) => (c === "_" ? c : `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`));
/** A link from a note to another file in the vault, relative to the note, as Markdown expects. */
export function relativeLink(from: string, to: string) {
  const [a, b] = [from.split("/").slice(0, -1), to.split("/")];
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  return [...a.slice(same).map(() => ".."), ...b.slice(same)].map(special).join("/");
}
/** The Markdown that shows a picture, or links to any other file. */
export function linkTo(from: string, to: string, name: string) {
  const text = name.replace(/\.[^.]*$/, "").replace(/[[\]\\]/g, " ").trim();
  return isPicture(to) ? `![${text}](${relativeLink(from, to)})` : `[${name.replace(/[[\]\\]/g, " ")}](${relativeLink(from, to)})`;
}
