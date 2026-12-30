// Moves, trashes or restores one item and kills this process, without cleanup, at the named step.
import { Vault, type Step } from "../../src/server/vault/vault.ts";
import type { Kind } from "../../src/server/vault/paths.ts";
const [root, state, step, action, kind, path] = process.argv.slice(2) as [string, string, Step, "move" | "trash" | "restore", Kind, string];
const vault = await Vault.open(root, state, async (at) => {
  if (at !== step) return;
  process.kill(process.pid, "SIGKILL");
  await new Promise(() => setInterval(() => {}, 1000));
});
const actor = { kind: "web", name: "Owner" } as const;
if (action === "restore") await vault.restoreTrash({ id: (await vault.listTrash())[0]!.id, actor });
else {
  const expected = (kind === "note" ? await vault.read(path) : await vault.inspect(path)).revision;
  if (action === "trash") await vault.trash({ path, kind, expected, actor });
  else await vault.move({ path, kind, expected, to: `Archive/${path}`, actor });
}
