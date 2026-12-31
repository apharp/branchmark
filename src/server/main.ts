import { mkdirSync } from "node:fs";
import { Accounts } from "./auth/accounts.ts";
import { readConfig } from "./config.ts";
import { VaultError } from "./errors.ts";
import { createApp } from "./http/app.ts";
import { lockState } from "./lock.ts";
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
  const vaults = new Vaults(accounts, config.vaults, config.state);
  mkdirSync(config.vaults, { recursive: true });
  await vaults.check();
  const app = await createApp(config, accounts, vaults, report);
  await vaults.openAll((id, error) => report(`Vault ${id} could not be opened`, error));
  const stopWatching = vaults.watch(undefined, (id, error) => report(`Outside changes in vault ${id} could not be recorded`, error));
  await app.listen({ host: config.host, port: config.port });
  console.log(`Branchmark is running at ${config.origin}`);
  if (!accounts.users().length) console.log("There are no users yet. Add one with: node src/server/admin.ts add-user <username>");

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    stopWatching();
    await app.close();
    await vaults.close();
    accounts.close();
    unlock();
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stop().catch((error) => { report("Stopping failed", error); process.exit(1); }); });
}

start().catch((error) => { console.error(`Branchmark did not start: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); });
