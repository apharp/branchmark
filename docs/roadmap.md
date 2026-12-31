# Roadmap

Ideas for the next version. Nothing here is built, promised or scheduled, and the details are still to be decided.

## 1. Encrypted vaults

Keep a vault's notes encrypted on disk. Today they are plain files that anyone who can read the folder can read.

To decide:

- **What it protects against:** a stolen disk or backup, or also the person who runs the server. The second is much harder, because the server needs the text to search it, show its history and serve AI apps.
- **What it gives up:** other programs such as Obsidian could not open an encrypted vault.
- **What else holds note text:** Git history, the search index, the trash, backups and copies in a private Git repository would need encrypting too.
- **Lost keys:** whether there is any way back in when the password or key is lost.

## 2. Allow outside edits, per vault

A setting for each vault, on by default, that says whether Branchmark looks for [changes made by other programs](outside-edits.md). Turning it off saves the work of checking.

What checking costs today: each vault's file names, sizes and times are compared every 5 seconds, and only files that changed are read again. Large vaults are checked less often, so that checking takes no more than about 2% of the time, with at most a minute between checks. The cost has not been measured on a real server, so measure it first.

To decide:

- **What happens to an outside edit when it is off:** Branchmark must still never overwrite one silently. Today, a note with an unrecorded change cannot be saved until the change is recorded.
- **Turning it on again:** whether changes made in the meantime are recorded or wait for a decision.

## 3. OAuth for AI apps (MCP)

Let AI apps connect through a sign-in page instead of an API token. ChatGPT needs this: [it cannot connect today](ai-apps.md#chatgpt).

To decide:

- **Who runs the sign-in:** Branchmark itself, or a provider such as Pocket ID.
- **What a person approves:** which vault the app may open, and whether it may edit, as with API tokens now.
- **Tokens:** they should keep working for apps that use them.
