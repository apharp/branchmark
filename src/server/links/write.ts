/** Characters that would end a Markdown link early, or mean something else in an address. */
const special = (text: string) => text.replace(/[\s%?#()<>[\]\\*`&]/g, (c) => encodeURIComponent(c).replace(/[()*]/g, (p) => `%${p.charCodeAt(0).toString(16).toUpperCase()}`));

/** A link from a note to another path in the vault, relative to the note, as Markdown expects. */
export function relativeLink(from: string, to: string) {
  const [a, b] = [from.split("/").slice(0, -1), to.split("/")];
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  const parts = [...a.slice(same).map(() => ".."), ...b.slice(same)].map(special);
  return parts[0]!.includes(":") ? `./${parts.join("/")}` : parts.join("/");
}
