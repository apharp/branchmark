// Manages users and backups from the command line. Safe to run while the server is running, except restore.
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Accounts } from "./auth/accounts.ts";
import { backUp, restoreBackup, type Report } from "./backup.ts";

const USAGE = `Usage: node src/server/admin.ts <command>
  users                    List users
  add-user <username>      Add a user. Asks for a password
  set-password <username>  Set a new password, sign the user out everywhere and disconnect single sign-on
  disable <username>       Block sign-in and API tokens
  enable <username>        Undo disable
  backup <folder> [keep]   Copy all vaults, their history and the accounts into a new folder inside it.
                           With a number, only that many backups are kept
  restore <backup>         Rebuild everything from one backup. VAULT_ROOT and STATE_ROOT must be empty`;

/** Asks without showing what is typed. Without a terminal, reads one line. */
async function askPassword(): Promise<string> {
  const terminal = process.stdin.isTTY === true;
  const lines = createInterface({ input: process.stdin, output: new Writable({ write: (_chunk, _encoding, done) => done() }), terminal });
  const ask = async (label: string) => {
    process.stderr.write(label);
    const answer = await lines.question("");
    process.stderr.write("\n");
    return answer;
  };
  try {
    if (!terminal) {
      for await (const line of lines) return line;
      throw new Error("No password was given.");
    }
    const password = await ask("Password (at least 12 characters): ");
    if (await ask("Again: ") !== password) throw new Error("The two passwords are different.");
    return password;
  } finally { lines.close(); }
}

function show({ folder, vaults, problems, complete }: Report, done: string) {
  for (const problem of problems) console.error(problem);
  console.log(`${done} ${folder}`);
  for (const { name, notes } of vaults) console.log(`  ${name}: ${notes} ${notes === 1 ? "note" : "notes"}`);
  if (!complete) { console.error("This backup does not hold every vault."); process.exitCode = 1; }
}

async function run([command, username, ...rest]: string[]) {
  const state = process.env.STATE_ROOT;
  if (!state) throw new Error("Set STATE_ROOT.");
  if (command === "backup" || command === "restore") {
    const keep = rest[0] === undefined ? undefined : Number(rest[0]);
    if (!username || rest.length > (command === "backup" ? 1 : 0) || (keep !== undefined && !(Number.isInteger(keep) && keep > 0))) throw new Error(USAGE);
    if (!process.env.VAULT_ROOT) throw new Error("Set VAULT_ROOT.");
    const places = { vaults: resolve(process.env.VAULT_ROOT), state: resolve(state) };
    if (command === "backup") show(await backUp({ ...places, to: resolve(username), keep }), "Backed up to");
    else show(await restoreBackup({ ...places, from: resolve(username) }), "Restored from");
    return;
  }
  const needsUser = ["add-user", "set-password", "disable", "enable"].includes(command ?? "");
  if ((!needsUser && command !== "users") || needsUser !== (username !== undefined) || rest.length) throw new Error(USAGE);
  const accounts = new Accounts(state);
  try {
    if (command === "users") {
      for (const user of accounts.users()) console.log(user.disabled ? `${user.username} (disabled)` : user.username);
      return;
    }
    if (command === "add-user") {
      const user = await accounts.createUser(username!, await askPassword());
      console.log(`Added ${user.username}.`);
      return;
    }
    const user = accounts.users().find((u) => u.username === username!.normalize("NFKC").trim().toLowerCase());
    if (!user) throw new Error("There is no such user.");
    if (command === "set-password") await accounts.setPassword(user.id, await askPassword(), { reset: true });
    else accounts.setDisabled(user.id, command === "disable", { force: true });
    console.log("Done.");
  } finally { accounts.close(); }
}

run(process.argv.slice(2)).catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
