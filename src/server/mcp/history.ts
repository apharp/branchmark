import { changesOf, grouped } from "../../shared/changes.ts";
import { VaultError } from "../errors.ts";
import type { RecentEntry } from "../vault/recent.ts";
import { checkPath } from "../vault/paths.ts";
import { revisionOf, type Actor, type Vault } from "../vault/vault.ts";
import type { ReadableVault } from "../vault/vaults.ts";

/** The most notes named for one change. */
const MAX_FILES = 10;
/** How many saves one call looks through. People's saves are frequent, and those close together count as one change. */
const MAX_SAVES = 1_000;
const MAX_HISTORY = 10_000;
/** The most of a diff that a tool which changes a note returns. */
export const MAX_DIFF = 10_000;

interface Range { since?: string | undefined; before?: string | undefined }

/** A date, which starts at midnight UTC, or a time with its zone. */
function moment(name: string, value: string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const time = new Date(value);
  if (!/^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d))?$/.test(value) || Number.isNaN(time.getTime()) || time.getTime() < 0)
    throw new VaultError("INVALID_INPUT", `${name} must be a date such as 2026-12-31, or a time such as 2026-12-31T09:00:00Z.`);
  return time;
}

const CHANGED = { added: "created", edited: "edited", deleted: "deleted", moved: "moved" };
const actionOf = ({ operation, files, others }: RecentEntry) => (operation === "several" && files.length === 1 && !others ? CHANGED[files[0]!.change] : operation);

/** What changed in the vault, newest first. The cursor is the last commit already covered. */
export async function recentChanges(vault: Pick<ReadableVault, "recent">, { path_prefix, limit, cursor, ...range }: Range & { path_prefix: string; limit: number; cursor?: string | undefined }) {
  const folder = path_prefix.replace(/\/$/, "");
  if (folder) checkPath(folder, "folder");
  const [since, until] = [moment("since", range.since), moment("before", range.before)];
  const found = await vault.recent({ limit: MAX_SAVES, notesOnly: true, folder, ...(cursor !== undefined && { before: cursor }), ...(since && { since }), ...(until && { until }) });
  let { entries, next } = found;
  const extra = changesOf(entries)[limit];
  if (extra) {
    // Stop before the first save of the next change. The link updates of a move come just before it, and belong with it.
    let end = entries.indexOf(extra.newest);
    const links = entries[end - 1];
    if (extra.links.length && links?.operation === "links" && links.request === extra.newest.request) end--;
    entries = entries.slice(0, end);
    next = entries.at(-1)!.commit;
  }
  return { changes: changesOf(entries).map(({ newest: e, oldest, saves, links }) => ({
    action: actionOf(e), time: e.time, by: e.author, via: e.source, ...(e.reason !== null && { change_note: e.reason }),
    ...(e.from !== null && { from: e.from }), ...(e.to !== null && { to: e.to }),
    notes: e.files.slice(0, MAX_FILES).map(({ change, path, from }) => ({ change: CHANGED[change], path, ...(from !== null && { from }) })),
    ...(e.files.length + e.others > MAX_FILES && { more_notes: e.files.length + e.others - MAX_FILES }),
    ...(links.length && { links_updated_in: links.slice(0, MAX_FILES).map((f) => f.path) }),
    ...(saves > 1 && { saves }), commit_id: e.commit, ...(oldest.previous && { previous_commit_id: oldest.previous }),
  })), ...(next && { next_cursor: next }) };
}

/** One note's changes, newest first. The cursor is how many were already returned. */
export async function noteHistory(vault: Pick<ReadableVault, "history">, { path, limit, cursor, ...range }: Range & { path: string; limit: number; cursor?: string | undefined }) {
  const [since, until] = [moment("since", range.since), moment("before", range.before)];
  const { entries, more } = await vault.history(path, MAX_HISTORY);
  if (!entries.length) throw new VaultError("NOT_FOUND", "Nothing is recorded for a note at that path.");
  const wanted = grouped(entries.filter(({ time }) => (!since || new Date(time) >= since) && (!until || new Date(time) < until)));
  const offset = Number(cursor ?? 0);
  const last = offset + limit >= wanted.length;
  return { path, changes: wanted.slice(offset, offset + limit).map(({ newest: e, oldest, saves }) => ({
    action: e.action, time: e.time, by: e.author, via: e.source, ...(e.reason !== null && { change_note: e.reason }),
    ...(e.path !== path && { path_then: e.path }), ...(e.action === "moved" && e.previous && { from: e.previous.path }), ...(e.guessed && { guessed: true }),
    ...(saves > 1 && { saves }), commit_id: e.commit, ...(oldest.previous && { previous_commit_id: oldest.previous.commit }),
  })), ...(!last && { next_cursor: String(offset + limit) }), ...(last && more && { older_changes_left_out: true }) };
}

/** What differs between a note at two commits, or between one and the note as it is now. */
export async function compareRevisions(vault: Pick<ReadableVault, "versionsAt" | "compare">, { path, older_commit_id, newer_commit_id }: { path: string; older_commit_id: string; newer_commit_id?: string | undefined }) {
  const [older = null, newer] = await vault.versionsAt(path, [older_commit_id, ...(newer_commit_id === undefined ? [] : [newer_commit_id])]);
  if (!older && newer === null) throw new VaultError("NOT_FOUND", "There was no note at that path in either version.");
  const { patch, binary } = await vault.compare(older, newer === undefined ? { current: path } : newer);
  return { patch, about: { path, older: { commit_id: older_commit_id, path: older?.path ?? null }, newer: newer === undefined ? { current: true, path } : { commit_id: newer_commit_id, path: newer?.path ?? null },
    same_text: !patch && !binary, ...(binary && { not_plain_text: true }) } };
}

/** Puts a note back to how it was right after a commit, as a new commit. Without `dry_run`, the caller must know the note as it is now. */
export async function restoreRevision(vault: Vault, { path, commit_id, expected_revision, dry_run, change_note, actor }:
  { path: string; commit_id: string; expected_revision?: string | undefined; dry_run: boolean; change_note?: string | undefined; actor: Actor }) {
  const now = await vault.read(path).then(({ revision }) => revision, (e) => { if (e instanceof VaultError && e.code === "NOT_FOUND") return null; throw e; });
  if (now === null) {
    const moved = await vault.movedTo(path);
    if (moved !== null) throw new VaultError("NOT_FOUND", "That note was moved. Use its present path.", { path: moved });
    if (expected_revision !== undefined) throw new VaultError("NOT_FOUND", "There is no note at that path now. To bring back a deleted one, leave out expected_revision.");
  } else if (expected_revision === undefined) {
    if (!dry_run) throw new VaultError("INVALID_INPUT", "Send the note's present revision as expected_revision. A dry run or read_note returns it.");
  } else if (expected_revision !== now) {
    throw new VaultError("REVISION_CONFLICT", "The note changed since you read it. Look at it again before restoring.", { revision: now });
  }
  const [version] = await vault.versionsAt(path, [commit_id]);
  if (!version) throw new VaultError("NOT_FOUND", "There was no note at that path after that commit. To undo a deletion, use the previous_commit_id of that change.");
  const { patch, binary } = await vault.compare(now === null ? null : { current: path }, version);
  const about = { path, restored_from: { commit_id, path: version.path }, dry_run, ...(now === null && { brings_back_deleted_note: true }), previous_revision: now };
  const difference = { diff: patch.slice(0, MAX_DIFF), ...(patch.length > MAX_DIFF && { diff_truncated: true }), ...(binary && { not_plain_text: true }) };
  if (dry_run) return { ...about, changed: now === null || now !== revisionOf(await vault.version(version)), revision: now, ...difference };
  const { changed, revision, commit } = await vault.restoreVersion({ path, version, expected: now, actor, reason: change_note });
  return { ...about, changed, revision, ...(changed && { commit_id: commit }), ...difference };
}
