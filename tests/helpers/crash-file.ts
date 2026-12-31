// Adds one picture and kills this process, without cleanup, at the named step.
import { Vault, type Step } from "../../src/server/vault/vault.ts";
const [root, state, step] = process.argv.slice(2) as [string, string, Step];
const vault = await Vault.open(root, state, async (at) => {
  if (at !== step) return;
  process.kill(process.pid, "SIGKILL");
  await new Promise(() => setInterval(() => {}, 1000));
});
await vault.addFile({ name: "map.png", bytes: new Uint8Array(Buffer.from("\x89PNG\r\n\x1a\ncrash", "latin1")), actor: { kind: "web", name: "Owner" } });
