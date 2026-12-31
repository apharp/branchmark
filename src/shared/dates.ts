/** Dates and templates, written like in Obsidian so that both can use the same settings. */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (n: number) => String(n).padStart(2, "0");

/** The week as ISO counts it: it starts on Monday, and the first one holds January 4. */
function isoWeek(at: Date) {
  const day = new Date(Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7)); // the week's Thursday decides its year
  return { year: day.getUTCFullYear(), week: Math.ceil(((day.getTime() - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7) };
}
function ordinal(n: number) { const tens = n % 100; return `${n}${tens > 10 && tens < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`; }

const PARTS: Record<string, (at: Date) => string | number> = {
  YYYY: (d) => String(d.getFullYear()).padStart(4, "0"), YY: (d) => two(d.getFullYear() % 100), Q: (d) => Math.floor(d.getMonth() / 3) + 1,
  MMMM: (d) => MONTHS[d.getMonth()]!, MMM: (d) => MONTHS[d.getMonth()]!.slice(0, 3), MM: (d) => two(d.getMonth() + 1), M: (d) => d.getMonth() + 1,
  DD: (d) => two(d.getDate()), Do: (d) => ordinal(d.getDate()), D: (d) => d.getDate(),
  dddd: (d) => DAYS[d.getDay()]!, ddd: (d) => DAYS[d.getDay()]!.slice(0, 3), dd: (d) => DAYS[d.getDay()]!.slice(0, 2), d: (d) => d.getDay(), E: (d) => d.getDay() || 7,
  GGGG: (d) => isoWeek(d).year, WW: (d) => two(isoWeek(d).week), W: (d) => isoWeek(d).week,
  HH: (d) => two(d.getHours()), H: (d) => d.getHours(), hh: (d) => two(d.getHours() % 12 || 12), h: (d) => d.getHours() % 12 || 12,
  mm: (d) => two(d.getMinutes()), m: (d) => d.getMinutes(), ss: (d) => two(d.getSeconds()), s: (d) => d.getSeconds(),
  A: (d) => (d.getHours() < 12 ? "AM" : "PM"), a: (d) => (d.getHours() < 12 ? "am" : "pm"),
};

/** Writes a date such as `YYYY-MM-DD`. Text in `[brackets]` stays as it is. Null when the pattern holds letters that mean nothing here. */
export function formatDate(at: Date, pattern: string): string | null {
  let out = "";
  for (const [part, text, letters] of pattern.matchAll(/\[([^\]]*)\]|(Do|([A-Za-z])\3*)|[^]/g)) {
    if (text !== undefined) out += text;
    else if (letters === undefined) out += part;
    else if (Object.hasOwn(PARTS, letters)) out += PARTS[letters]!(at);
    else return null;
  }
  return out;
}

/** Fills in `{{title}}`, `{{date}}` and `{{time}}`, the last two with a pattern of their own if they have one, as in `{{date:D MMMM YYYY}}`. Anything else stays as written. */
export const fillTemplate = (text: string, { title, now }: { title: string; now: Date }) =>
  text.replace(/\{\{\s*(title|date|time)\s*(?::([^{}\r\n]*))?\}\}/gi, (whole, name: string, pattern?: string) => {
    const what = name.toLowerCase();
    if (what === "title") return pattern === undefined ? title : whole;
    return formatDate(now, pattern?.trim() || (what === "date" ? "YYYY-MM-DD" : "HH:mm")) ?? whole;
  });

/** Where a vault keeps its templates and daily notes. An empty folder is the top of the vault. */
export interface Layout { templates: string; daily: string; /** The pattern that names a daily note, without `.md`. */ dailyName: string; /** The template a daily note starts from. */ dailyTemplate: string | null }

/** The path of a day's note, or null when the pattern cannot be used. */
export function dailyPath({ daily, dailyName }: Pick<Layout, "daily" | "dailyName">, at: Date): string | null {
  const name = formatDate(at, dailyName)?.trim();
  return name && !name.split("/").some((part) => !part.trim() || part.startsWith(".")) && !name.includes("\\") ? `${daily ? `${daily}/` : ""}${name}.md` : null;
}
/** Whether a pattern names every day differently. */
export const namesEachDay = (pattern: string) => {
  const names = new Set<string | null>();
  for (let i = 0; i < 800; i++) names.add(dailyPath({ daily: "", dailyName: pattern }, new Date(2024, 0, 1 + i, 12)));
  return names.size === 800 && !names.has(null);
};
