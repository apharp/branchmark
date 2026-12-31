import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Makes sure only one server uses a state folder. The system releases the lock if the process dies. */
export function lockState(state: string): () => void {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(state, "server.lock"));
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if (/locked/.test(String(error))) throw new Error("Another Branchmark server is already using this state folder.");
    throw error;
  }
  return () => db.close();
}
