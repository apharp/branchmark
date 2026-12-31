import { randomInt } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Accounts } from "./auth/accounts.ts";
import { readConfig } from "./config.ts";
import { VaultError } from "./errors.ts";
import { createApp } from "./http/app.ts";
import { lockState } from "./lock.ts";
import { Nightly } from "./nightly.ts";
import { Vaults } from "./vault/vaults.ts";

/** Never logs note content, passwords or tokens. A file error may name the file. */
const report = (message: string, error: unknown) => {
  const cause = error instanceof VaultError && error.details.cause ? ` (${String(error.details.cause)})` : "";
  console.error(`${new Date().toISOString()} ${message}: ${error instanceof VaultError ? `${error.code} ` : ""}${error instanceof Error ? error.message : String(error)}${cause}`);
};

async function start() {
  const config = readConfig(process.env);
  const unlock = lockState(config.state);
  const accounts = new Accounts(config.state);
  const vaults = new Vaults(accounts, config.vaults, config.state, config.openFrom);
  mkdirSync(config.vaults, { recursive: true });
  await vaults.check();
  const built = join(import.meta.dirname, "../../dist/web");
  const web = existsSync(join(built, "index.html")) ? built : null;
  // Anyone who can reach a public address could otherwise make themselves the first user.
  const setupCode = config.local || accounts.users().length ? null : Array.from({ length: 12 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[randomInt(31)]).join("");
  const nightly = new Nightly(accounts, { vaults: config.vaults, state: config.state, to: config.backups }, report);
  const app = await createApp(config, accounts, vaults, report, undefined, { web, setupCode, nightly });
  await vaults.openAll((id, error) => report(`Vault ${id} could not be opened`, error));
  const stopWatching = vaults.watch(undefined, (id, error) => report(`Outside changes in vault ${id} could not be recorded`, error));
  const stopSending = vaults.watchRemotes((id, error) => report(`The copy of vault ${id} could not be sent`, error));
  await app.listen({ host: config.host, port: config.port });
  const stopNightly = nightly.watch();
  console.log(`Branchmark is running at ${config.origin}`);
  if (!web) console.log("The web app is not built. Run: npm run build");
  if (!accounts.users().length) console.log(`There are no users yet. Open ${config.origin} to create the first one.${setupCode ? ` Setup code: ${setupCode}` : ""}`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    stopWatching();
    stopSending();
    stopNightly();
    await app.close();
    await vaults.close();
    accounts.close();
    unlock();
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stop().catch((error) => { report("Stopping failed", error); process.exit(1); }); });
}

start().catch((error) => { console.error(`Branchmark did not start: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); });
