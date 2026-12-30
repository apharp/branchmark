// Saves one note and kills this process, without cleanup, at the named step.
import { Vault, type Step } from "../../src/server/vault/vault.ts";
const [root, state, step, path, expected, text] = process.argv.slice(2) as [string, string, Step, string, string, string];
const vault = await Vault.open(root, state, async (at) => {
  if (at !== step) return;
  process.kill(process.pid, "SIGKILL");
  await new Promise(() => setInterval(() => {}, 1000));
});
await vault.save({ path, expected: expected || null, bytes: new TextEncoder().encode(text), actor: { kind: "web", name: "Owner" } });
