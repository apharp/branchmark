// Manages users from the command line. Safe to run while the server is running.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { Accounts } from "./auth/accounts.ts";

const USAGE = `Usage: node src/server/admin.ts <command>
  users                    List users
  add-user <username>      Add a user. Asks for a password
  set-password <username>  Set a new password and sign the user out everywhere
  disable <username>       Block sign-in and API tokens
  enable <username>        Undo disable`;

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

async function run([command, username, ...rest]: string[]) {
  const state = process.env.STATE_ROOT;
  if (!state) throw new Error("Set STATE_ROOT.");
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
    if (command === "set-password") await accounts.setPassword(user.id, await askPassword());
    else accounts.setDisabled(user.id, command === "disable");
    console.log("Done.");
  } finally { accounts.close(); }
}

run(process.argv.slice(2)).catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
