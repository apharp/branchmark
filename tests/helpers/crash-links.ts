// Renames a note that others link to, and kills this process, without cleanup, at the named step.
import { Vault } from "../../src/server/vault/vault.ts";
const [root, state, step, nth] = process.argv.slice(2) as [string, string, string, string];
let left = Number(nth);
const vault = await Vault.open(root, state, async (at) => {
  if (at !== step || --left > 0) return;
  process.kill(process.pid, "SIGKILL");
  await new Promise(() => setInterval(() => {}, 1000));
});
await vault.move({ path: "Old.md", to: "Sub/New.md", kind: "note", expected: (await vault.read("Old.md")).revision, links: true, actor: { kind: "web", name: "Owner" } });
