// Records outside changes and kills this process, without cleanup, at the named step.
import { Vault, type Step } from "../../src/server/vault/vault.ts";
const [root, state, step] = process.argv.slice(2) as [string, string, Step];
const vault = await Vault.open(root, state, async (at) => {
  if (at !== step) return;
  process.kill(process.pid, "SIGKILL");
  await new Promise(() => setInterval(() => {}, 1000));
});
await vault.recordOutside(0);
await vault.recordOutside(60_000);
