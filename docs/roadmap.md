# Roadmap

Ideas for a later version. Nothing here is built, promised or scheduled, and the details are still to be decided. Sizes are rough guesses.

| Idea | Size |
| --- | --- |
| [Encrypted vaults](#encrypted-vaults) | Large |
| [Create accounts at single sign-on](#create-accounts-at-single-sign-on) | Small to medium |
| [Smaller ideas](#smaller-ideas) | Small |

## Encrypted vaults

Keep a vault's notes encrypted on disk. Today they are plain files that anyone who can read the folder can read.

To decide:

- **What it protects against:** a stolen disk or backup, or also the person who runs the server. The second is much harder, because the server needs the text to search it, show its history and serve AI apps.
- **What it gives up:** other programs such as Obsidian could not open an encrypted vault.
- **What else holds note text:** Git history, the search index, the trash, backups and copies in a private Git repository would need encrypting too.
- **Lost keys:** whether there is any way back in when the password or key is lost.

## Create accounts at single sign-on

An option, off by default, that makes a Branchmark account the first time someone signs in through a provider such as Pocket ID. Today an administrator adds each person, who signs in once with a password and then [connects the provider](running.md#single-sign-on).

- **Who gets in:** ideally only people in a group at the provider that the administrator chooses. Without a group, anyone with an account at the provider would get one here.
- **Names:** the username at the provider may name a new account. It is never used to find an existing one, because whoever gets that name at the provider would then get the account and its notes. Existing accounts are still connected under Settings, Account.

To decide:

- **A name that is already taken:** refuse the sign-in, or give the new account another name.
- **Leaving the group:** whether someone who is taken out of it can still sign in here.
- **Passwords:** whether these accounts can have one too, for when the provider is down.

## Smaller ideas

Left out of the last round of work, to be decided when someone needs them:

- **Rename a tag** in every note at once.
- **Attachments for AI apps:** let them read, move or delete pictures and other files.
- **Apps that register themselves** (Dynamic Client Registration), for AI apps that cannot sign in without it.
