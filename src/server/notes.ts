import { decodeNote } from "./edits/changeset.ts";
import type { Edited } from "./edits/operations.ts";
import { VaultError } from "./errors.ts";
import type { Actor, SaveResult, Vault } from "./vault/vault.ts";

export interface EditResult extends SaveResult { previous: string; diff: string; matches?: number }

/** Reads a note as text. The byte order mark, if any, is left out, and is kept when the note is edited. */
export async function readText(vault: Pick<Vault, "read">, path: string) {
  const { bytes, revision } = await vault.read(path);
  return { revision, text: decodeNote(bytes).text };
}

/** Applies an edit to the exact version the caller last read. A dry run stops before anything is written, and has no commit. */
export async function editNote(vault: Vault, { path, expected, actor, reason, dryRun = false }: { path: string; expected: string; actor: Actor; reason?: string | undefined; dryRun?: boolean },
  edit: (original: Uint8Array) => Edited | Promise<Edited>): Promise<Omit<EditResult, "commit"> & { commit: string | null }> {
  const { bytes, revision } = await vault.read(path);
  if (revision !== expected)
    throw new VaultError("REVISION_CONFLICT", "The note changed since you read it. Read it again and reapply your edit.", { revision });
  const { bytes: next, ...about } = await edit(bytes);
  if (dryRun) return { ...about, changed: !Buffer.from(bytes).equals(next), previous: revision, revision, commit: null };
  return { ...about, previous: revision, ...await vault.save({ path, expected, bytes: next, actor, reason }) };
}
