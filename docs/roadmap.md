# Roadmap

Ideas for the next version. Nothing here is built, promised or scheduled, and the details are still to be decided. Sizes are rough guesses.

| Idea | Size |
| --- | --- |
| [Encrypted vaults](#1-encrypted-vaults) | Large |
| [Allow outside edits, per vault](#2-allow-outside-edits-per-vault) | Small |
| [OAuth for AI apps (MCP)](#3-oauth-for-ai-apps-mcp) | Large |
| [File and folder tools for AI apps (MCP)](#4-file-and-folder-tools-for-ai-apps-mcp) | Medium |
| [Nightly backups](#5-nightly-backups) | Small to medium |
| [Templates and a daily note](#6-templates-and-a-daily-note) | Small |
| [Browse by tag](#7-browse-by-tag) | Medium |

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

## 4. File and folder tools for AI apps (MCP)

Let AI apps do more of what the web app already does. Today they can [list, search, read, create and edit notes](ai-apps.md#what-an-app-can-do).

- **Create a folder.**
- **Rename or move** a note or folder, and update the links to it in other notes.
- **Delete** a note or folder, only to the trash, so that it can be restored. AI apps would not be able to empty the trash.

Tokens for reading only would still not change anything. Attachments are left for later.

To decide:

- **Large changes:** whether moving or deleting a folder with many notes needs a limit or an extra check first.
- **Existing editing tokens:** whether they get the new tools, or a person has to allow moving and deleting separately.

## 5. Nightly backups

Let Branchmark make its own backups on a schedule. Today [the backup command](running.md#back-up) has to be run by hand or by another scheduler.

To decide:

- **Settings:** when it runs, how many backups to keep, and whether it is on by default.
- **Failures:** how an administrator hears that a backup failed or did not run.

## 6. Templates and a daily note

Start a new note from a template, and open or create today's note in one step.

To decide:

- **Where they live:** which folder holds the templates, which holds the daily notes, and how daily notes are named. Matching Obsidian's choices would let both use the same ones.
- **What a template can fill in:** such as the date and the note's title.

## 7. Browse by tag

List the tags in a vault, and show the notes that have one. Today search finds tags, but there is no list of them.

To decide:

- **Nested tags:** whether `#project/house` also appears under `#project`, as in Obsidian.
- **Renaming a tag:** whether Branchmark can change it in every note at once, or that comes later.
