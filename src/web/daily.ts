import { dailyPath, fillTemplate, type Layout } from "../shared/dates.ts";
import { ApiError, api, query } from "./api.ts";
import { title } from "./paths.ts";

export interface Templates { layout: Layout; /** Paths of the notes in the templates folder. */ templates: string[] }
export const templatesOf = (vault: string) => api<Templates>("GET", `/vaults/${vault}/templates`);

/** Finds the note of today, by this device's clock, or makes it from its template. */
export async function openToday(vault: string, canEdit: boolean, now = new Date()): Promise<{ path: string; made: boolean }> {
  const { layout } = await templatesOf(vault);
  const path = dailyPath(layout, now);
  if (path === null) throw new ApiError("INVALID_INPUT", "The name set for daily notes cannot be used. The vault’s owner can change it in Settings.");
  const read = (path: string) => api<{ content: string }>("GET", `/vaults/${vault}/notes${query({ path })}`);
  try { await read(path); return { path, made: false }; } catch (error) { if (!(error instanceof ApiError && error.code === "NOT_FOUND")) throw error; }
  if (!canEdit) throw new ApiError("NOT_FOUND", "There is no note for today yet.");
  let text = "";
  if (layout.dailyTemplate) text = (await read(layout.dailyTemplate).catch((error) => {
    throw error instanceof ApiError && error.code === "NOT_FOUND" ? new ApiError("NOT_FOUND", `The template for daily notes, “${title(layout.dailyTemplate!)}”, is not there. The vault’s owner can choose another in Settings.`) : error;
  })).content;
  try {
    await api("POST", `/vaults/${vault}/notes`, { path, content: fillTemplate(text, { title: title(path), now }) });
    return { path, made: true };
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "ALREADY_EXISTS")) throw error;
    const other = error.details.path as string | undefined; // the same name with other capitals
    if (other !== undefined && !/\.md$/i.test(other)) throw new ApiError("ALREADY_EXISTS", `There is already a folder called “${other}”. The vault’s owner can set the daily notes folder to it in Settings.`);
    return { path: other ?? path, made: false };
  }
}
