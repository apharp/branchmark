import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VaultError } from "./errors.ts";

/** Takes a lock that the system releases if the process dies. Null when another process, or this one, has it. */
function take(file: string): (() => void) | null {
  const db = new DatabaseSync(file);
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if (/locked/.test(String(error))) return null;
    throw error;
  }
  return () => db.close();
}

/** Makes sure only one server uses a state folder. */
export function lockState(state: string): () => void {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const unlock = take(join(state, "server.lock"));
  if (!unlock) throw new Error("Another Branchmark server is already using this state folder.");
  return unlock;
}

/** Waits for a lock. The server holds a vault's lock for each change, and a backup while it copies. */
export async function waitForLock(file: string, limit = Infinity): Promise<() => void> {
  const from = performance.now();
  for (;;) {
    const unlock = take(file);
    if (unlock) return unlock;
    if (performance.now() - from > limit) throw new VaultError("IO_ERROR", "A backup is copying this vault, and it is taking long. Nothing was changed. Try again later.");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
