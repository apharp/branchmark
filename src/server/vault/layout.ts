import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { dailyPath, namesEachDay, type Layout } from "../../shared/dates.ts";
import { VaultError } from "../errors.ts";
import { checkPath, isNote } from "./paths.ts";

export const DEFAULTS: Layout = { templates: "Templates", daily: "Daily", dailyName: "YYYY-MM-DD", dailyTemplate: null };

/** Checks what a person chose. The folders need not be there yet. */
export function checkLayout(layout: Layout): Layout {
  const folder = (path: string) => { const clean = path.trim().replace(/^\/+|\/+$/g, ""); if (clean) checkPath(clean, "folder"); return clean; };
  const clean = { templates: folder(layout.templates), daily: folder(layout.daily), dailyName: layout.dailyName.trim(), dailyTemplate: layout.dailyTemplate };
  if (clean.dailyTemplate !== null) checkPath(clean.dailyTemplate, "note");
  const path = dailyPath(clean, new Date());
  if (path === null || !namesEachDay(clean.dailyName)) throw new VaultError("INVALID_INPUT", "That name does not work for daily notes. Use one that is different every day, such as YYYY-MM-DD.");
  checkPath(path, "note");
  return clean;
}

/** One of Obsidian's settings files, which may be anything. */
async function settings(root: string, name: string): Promise<Record<string, unknown> | null> {
  const parts = [".obsidian", name];
  try {
    for (const [i] of parts.entries()) {
      const stat = await lstat(join(root, ...parts.slice(0, i + 1)));
      if (i === 0 ? !stat.isDirectory() : !stat.isFile() || stat.size > 100_000) return null; // links are not followed
    }
    const value: unknown = JSON.parse(await readFile(join(root, ...parts), "utf8"));
    return value && typeof value === "object" ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/** What Obsidian uses in this vault, where it says so and Branchmark can do the same. */
export async function obsidianLayout(root: string): Promise<Layout | null> {
  const [templates, daily] = await Promise.all([settings(root, "templates.json"), settings(root, "daily-notes.json")]);
  if (!templates && !daily) return null;
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const template = text(daily?.template).replace(/^\/+/, "");
  try {
    return checkLayout({ templates: text(templates?.folder) || DEFAULTS.templates, daily: daily ? text(daily.folder) : DEFAULTS.daily, dailyName: text(daily?.format) || DEFAULTS.dailyName,
      dailyTemplate: template ? (isNote(template) ? template : `${template}.md`) : null });
  } catch { return null; }
}
