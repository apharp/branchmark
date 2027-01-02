# Roadmap

Ideas for a later version. Nothing here is built, promised or scheduled, and the details are still to be decided. Sizes are rough guesses.

| Idea | Size |
| --- | --- |
| [Encrypted vaults](#encrypted-vaults) | Large |
| [Create accounts at single sign-on](#create-accounts-at-single-sign-on) | Small to medium |
| [Several vaults for one AI app](#several-vaults-for-one-ai-app) | Medium |
| [Review what AI apps changed](#review-what-ai-apps-changed) | Medium |
| [Sign-in for apps on your own computer](#sign-in-for-apps-on-your-own-computer) | Small to medium |
| [Search by meaning](#search-by-meaning) | Large |
| [Quick capture from a phone](#quick-capture-from-a-phone) | Small to medium |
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

## Several vaults for one AI app

Let one API token, or one app that signed in, open several vaults that a person picks. Today [each opens exactly one](ai-apps.md#what-an-app-can-do), so an app needs a token or a connection for every vault.

- **Choosing:** tick the vaults when making a token, and on the page where an app asks to be let in. A new vault is never added by itself.
- **For the app:** it needs a way to see which vaults it may open, and to say which one it means each time it reads or changes something.

To decide:

- **Permissions:** the same for every chosen vault, or set for each, such as reading one and editing another.
- **Changing the choice later:** whether vaults can be added to or taken off a token or connection under Settings, without making a new one.
- **Searching:** one vault at a time, or all the chosen ones at once.
- **Mixing vaults:** an app that opens several can carry text from one into another, which matters when some are shared with other people.

## Review what AI apps changed

One page that shows what AI apps changed and why, with an undo button for each change. Today Recent changes lists everyone's changes together and can undo them, but the web app does not show the [note an app can add](ai-apps.md#what-an-app-can-do) to say why it changed something.

- **On the page:** the app, the time, its reason if it gave one, and what was added and removed.
- **Undo:** one click, as a new change, so nothing is lost from History.

To decide:

- **Where it goes:** a page of its own, or a filter and the reasons added to Recent changes.
- **Marking as reviewed:** whether changes stay listed until someone has looked at them.
- **Undoing several at once:** such as everything one app did in an hour.
- **Notes edited since:** what undo does when someone has changed the same note after the app did.

## Sign-in for apps on your own computer

Let apps that run on your own computer, such as Unsloth, connect by signing in. Today Branchmark refuses them, because it only accepts apps that describe themselves at a public `https` address, and Unsloth gives a `http://127.0.0.1` address instead. Such apps can use [an API token](ai-apps.md#make-a-token) for now.

To decide:

- **How:** accept addresses on the same computer as an app's name, or let apps register themselves (Dynamic Client Registration), which would also help other apps that cannot sign in without it.
- **Trust:** nobody can check who such an app really is, so the page that asks to let it in has to say so clearly.

## Search by meaning

Find notes about a subject even when they use other words, in the web app and for AI apps. Today search looks for the words themselves.

To decide:

- **Where the work happens:** a model on the server keeps notes private but needs more memory and processing power. An outside service is lighter, but receives the text of the notes.
- **Together with word search:** one mixed list of results, or a separate choice.
- **Size and speed:** how large the extra index gets, and how long the first one takes on a small server.

## Quick capture from a phone

Save a thought, link or picture from a phone in a few taps, without first finding the right note.

To decide:

- **How it opens:** an icon on the home screen, the phone's share menu, or both. What works differs between iPhone and Android.
- **Where it goes:** the daily note, an inbox note, or a new note each time.
- **Without a connection:** whether a capture waits on the phone until the server can be reached.

## Smaller ideas

Left out of the last round of work, to be decided when someone needs them:

- **Rename a tag** in every note at once.
- **Attachments for AI apps:** let them read, move or delete pictures and other files.
