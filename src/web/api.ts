export interface User { id: string; username: string; admin: boolean }
export interface VaultInfo { id: string; name: string; access: "read" | "edit" }
export interface Listing { folders: string[]; notes: string[] }
export interface Version { commit: string; path: string }
export interface HistoryEntry extends Version {
  action: "created" | "edited" | "moved" | "deleted" | "restored"; previous: Version | null; time: string; author: string;
  source: "web" | "mcp" | "system" | "outside" | "external"; userId: string | null; summary: string; guessed: boolean;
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

export async function api<T = void>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: object): Promise<T> {
  let reply: Response;
  let data: any = null;
  try {
    reply = await fetch(`/api${url}`, { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    const text = await reply.text();
    if (text) data = JSON.parse(text);
  } catch { throw new ApiError("OFFLINE", "The server cannot be reached."); }
  if (reply.ok) return data as T;
  if (reply.status === 401 && data?.error?.code === "SIGNED_OUT") signedOut.dispatchEvent(new Event("signed-out"));
  throw new ApiError(data?.error?.code ?? "IO_ERROR", data?.error?.message ?? "Something went wrong on the server.", data?.error?.details);
}
export const query = (params: Record<string, string | number>) => `?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;
