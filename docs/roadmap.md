# Roadmap

Ideas for a later version. Nothing here is built, promised or scheduled, and the details are still to be decided. Sizes are rough guesses.

| Idea | Size |
| --- | --- |
| [Encrypted vaults](#encrypted-vaults) | Large |
| [Smaller ideas](#smaller-ideas) | Small |

## Encrypted vaults

Keep a vault's notes encrypted on disk. Today they are plain files that anyone who can read the folder can read.

To decide:

- **What it protects against:** a stolen disk or backup, or also the person who runs the server. The second is much harder, because the server needs the text to search it, show its history and serve AI apps.
- **What it gives up:** other programs such as Obsidian could not open an encrypted vault.
- **What else holds note text:** Git history, the search index, the trash, backups and copies in a private Git repository would need encrypting too.
- **Lost keys:** whether there is any way back in when the password or key is lost.

## Smaller ideas

Left out of the last round of work, to be decided when someone needs them:

- **Rename a tag** in every note at once.
- **Attachments for AI apps:** let them read, move or delete pictures and other files.
- **Apps that register themselves** (Dynamic Client Registration), for AI apps that cannot sign in without it.
