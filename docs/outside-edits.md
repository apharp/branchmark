# Edit notes in other programs

A vault is an ordinary folder of Markdown files, so Obsidian, a text editor, a sync tool or a script can change the notes too. Branchmark notices, shows the change, and records it in the history. It never changes a file to do that.

Running Branchmark and Obsidian on the same vault at the same time has not been tested yet. This page describes how Branchmark is built to handle it.

## Which folder to open

Point the other program at the folder Branchmark really uses:

| How you opened the vault | Folder to edit |
| --- | --- |
| Use the folder itself | Your own folder, such as `notes/Personal` |
| Work on a copy | The copy, such as `vault/personal`. Edits to the original never reach Branchmark. |
| Started empty | Its folder inside `vault` |

The user in `APP_UID` must be able to read and write everything in it, including files the other program makes.

## What happens to an edit

1. Branchmark compares the folder with the last recorded version every 5 seconds. Large vaults are checked less often, at most a minute apart.
2. Once a file has stayed the same for 10 seconds, the change is recorded as a Git commit. Edits made before then become one version.
3. The note shows the new text in the web app. In History and Recent changes, the change is marked "Another program", and can be compared and undone like any other. Recent changes can show only those, with **By other programs**.

Changes made while Branchmark was not running are found when it starts.

| What the other program did | What Branchmark does |
| --- | --- |
| Edited or added a note | Records it. |
| Renamed or moved a note without editing it | Records it as a move, so the history follows. If several notes have the same text and it cannot tell which is which, it records new notes and asks about the missing ones. |
| Renamed and edited a note at once | Records a new note, and asks about the missing one. |
| Deleted a note | Asks you. |
| Changed more than 20 files at once | Asks you, because it can mean a sync problem. Renaming a large folder counts too. |
| Added a picture or other file | Shows the types it supports, but does not record them in the history. Later changes are recorded only for files Git already tracks. |
| Changed something Git ignores, or in a folder with its own Git repository | Nothing. |
| Changed a hidden file, such as in `.obsidian` | Nothing, unless Git already tracks that file. Then it asks you. |

## Changes that wait for you

When something needs a decision, people who can edit the vault see a banner: "made outside Branchmark need your decision". Choose **Review**.

- **Files that disappeared:** **Accept** records the deletion. **Put back** restores the last recorded version. Files deleted by another program do not go to Branchmark's trash, but recorded versions stay in the history.
- **Many changes at once:** **Accept** them if you expected them. If you did not, stop the sync and fix the files first. Nothing is recorded until you accept.
- **Hidden files:** **Accept** records them.
- **Files replaced by links:** Branchmark cannot record these. Put the real file back with the other program.

Until a change is recorded, you can read that note, but saving, moving or deleting it in Branchmark has to wait. Other notes are not affected.

## When both change the same note

- **You have nothing unsaved in Branchmark:** the open note updates to the new text.
- **You have unsaved text in Branchmark:** it stops and shows both versions. Choose **Keep mine**, **Use the saved version** or **Copy my text**. Nothing is merged for you.
- **The note was moved or deleted elsewhere while you were typing:** your text stays in the browser, and you can save it there again.
- **An AI app is editing:** its edit is refused if the note changed since the app read it, or if the change is not recorded yet. It has to read the note again or try later.
- **The other program saves over Branchmark's version:** Branchmark records the new text, and its own earlier save stays in the history.

Two risks remain:

- If another program writes at the very moment Branchmark saves, within a few milliseconds, its change can be lost.
- Branchmark cannot see text that is still unsaved in the other program.

## Turning it off

If only Branchmark changes the notes in a vault, its owner can turn off **Allow outside edits** under Settings, Vaults, Manage. It is on for every vault at first.

- Branchmark then stops checking the folder every few seconds. On the Mac it was built on, one check took 0.02 seconds for 1,000 notes and 0.09 for 10,000. A slow or network disk takes longer.
- A change made by another program anyway is never overwritten. It is not recorded by itself either: it waits until someone who can edit the vault accepts it, and until then that note cannot be saved, moved or deleted here.
- Branchmark still looks when you open the vault and when something in it changes, so the banner may appear later than before.
- Turned on again, it records what changed meanwhile by the usual rules.

## Links

Branchmark updates links in other notes only for moves made in Branchmark. After a move by another program, that program has to update them, as Obsidian can. **Broken links** in the vault menu lists any that no longer work. Links like `[[Note]]` follow Obsidian's rules, so they lead to the same note in both.

## Obsidian

- If `.obsidian` is tracked in a repository you brought with you, Obsidian's own settings files will keep asking for a decision. To stop that, run `git rm -r --cached .obsidian` in the vault and commit. The files stay on disk.
- Obsidian's `.trash` folder is hidden, so a note deleted into it counts as deleted here.

## Sync tools

Leave the `.git` folder out of the sync. Syncing it can damage the history. To keep a copy of the history elsewhere, use [a private Git repository](running.md#a-copy-in-a-private-git-repository) instead.

## Your own Git commands

You can commit in the vault yourself. Those commits appear in the history under your Git name. While a merge, rebase or similar is unfinished, Branchmark records nothing until you finish it.
