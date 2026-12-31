/** When notes save: after a pause in typing, or only when told to. */
export type Saving = "auto" | "manual";
export interface User { id: string; username: string; admin: boolean; saving: Saving; /** Whether they can sign in through the provider. */ linked: boolean }
/** Nightly backups, as an administrator sees them. */
export interface Nightly { on: boolean; at: string; zone: string; keep: number; possible: boolean; running: boolean; problem: string | null }
export interface VaultInfo { id: string; name: string; access: "read" | "edit"; /** Whether it is this person's own. */ owner: boolean; ownerName: string; /** Whether edits by other programs are recorded. */ outside: boolean }
/** A vault's name, with its owner when it is someone else's. */
export const vaultLabel = (vault: VaultInfo) => (vault.owner ? vault.name : `${vault.name} (${vault.ownerName})`);
export interface Listing { folders: string[]; notes: string[]; /** Pictures and other attachments. */ files: string[] }
export interface Version { commit: string; path: string }
export interface HistoryEntry extends Version {
  action: "created" | "edited" | "moved" | "deleted" | "restored" | "links"; previous: Version | null; time: string; author: string;
  source: "web" | "mcp" | "system" | "outside" | "external"; userId: string | null; summary: string; guessed: boolean; reason: string | null;
}
export interface RecentFile { change: "added" | "edited" | "deleted" | "moved"; path: string; from: string | null }
/** One commit in a vault. "links" belongs to the move with the same `request`. */
export interface RecentEntry {
  commit: string; previous: string | null; time: string; author: string; source: HistoryEntry["source"]; userId: string | null;
  operation: "created" | "edited" | "moved" | "deleted" | "restored" | "links" | "imported" | "several";
  from: string | null; to: string | null; request: string | null; reason: string | null; files: RecentFile[]; /** How many files are not listed. */ others: number;
}
export interface VaultEvent { operation: string; from: string | null; to: string | null; paths: string[]; revision: string | null; actor: { kind: string; name: string } | null }

export class ApiError extends Error {
  /** The server's code, or OFFLINE when it could not be reached. */
  code: string;
  details: Record<string, unknown>;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) { super(message); this.code = code; this.details = details; }
}
export const messageOf = (error: unknown) => (error instanceof ApiError ? error.message : "Something went wrong in the app. Reload the page and try again.");

/** Sent when the server says nobody is signed in any more. */
export const signedOut = new EventTarget();

export async function api<T = void>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: object | Blob): Promise<T> {
  let reply: Response;
  let data: any = null;
  const json = body && !(body instanceof Blob) ? JSON.stringify(body) : null;
  try {
    reply = await fetch(`/api${url}`, { method, ...(body && (body instanceof Blob ? { headers: { "Content-Type": "application/octet-stream" }, body } : { headers: { "Content-Type": "application/json" }, body: json })), ...(json && json.length < 20_000 && { keepalive: true }) }); // finishes even if the page closes
    const text = await reply.text();
    if (text) data = JSON.parse(text);
  } catch { throw new ApiError("OFFLINE", "The server cannot be reached."); }
  if (reply.ok) return data as T;
  if (reply.status === 401 && data?.error?.code === "SIGNED_OUT") signedOut.dispatchEvent(new Event("signed-out"));
  throw new ApiError(data?.error?.code ?? "IO_ERROR", data?.error?.message ?? "Something went wrong on the server.", data?.error?.details);
}
export const query = (params: Record<string, string | number>) => `?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;

/** Adds a picture or another file to the vault. Returns where it was put. */
export const addFile = async (vault: string, file: File) => {
  // Browsers call every pasted picture "image.png".
  const day = new Date().toLocaleDateString("sv"); // year-month-day
  const name = /^image\.\w+$/i.test(file.name) ? file.name.replace(/^image/i, `Pasted ${day}`) : file.name;
  return { name, ...await api<{ path: string }>("POST", `/vaults/${vault}/attachments${query({ name })}`, file.slice(0, file.size, "application/octet-stream")) };
};
