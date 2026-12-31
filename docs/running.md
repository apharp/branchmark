# Running Branchmark

Commands are run in the folder that holds `compose.yaml`.

## Set up

You need Docker and an HTTPS address. For one computer only, use `BASE_URL=http://localhost:8080` and skip the proxy.

1. Copy `.env.example` to `.env` and fill it in.
2. Create the vault, state, notes and backup folders. They must belong to the user in `APP_UID` and `APP_GID`. Docker makes missing folders as root, and Branchmark then cannot write to them.
3. Start it: `docker compose up -d --build`.
4. Open the address and create your account. The setup code is in `docker compose logs branchmark`.

Keep the vault and state folders on a local disk. Network disks do not lock and replace files reliably.

### HTTPS with Caddy

```caddyfile
notes.example.com {
	reverse_proxy branchmark:8080
}
```

- Put Caddy and Branchmark on one Docker network. If Caddy runs on the host itself, proxy to `127.0.0.1:8080`.
- Set `TRUSTED_PROXIES` to the address Caddy has on that network. Without it, sign-in limits treat everyone as one visitor.
- Branchmark has no protection of its own against floods of traffic. Keep it on your network or VPN unless you need it to be public.

### AI apps

Create an API token under Settings. It opens one vault, for reading only or for editing, and is shown once.

- Address: `https://notes.example.com/mcp`
- Header: `Authorization: Bearer <token>`

In Claude Code: `claude mcp add --transport http branchmark https://notes.example.com/mcp --header "Authorization: Bearer <token>"`

An AI with an editing token can change any note in that vault. Every change is in History and can be undone. Changing your password does not stop tokens. Revoke them under Settings.

### Users

`docker compose exec branchmark node src/server/admin.ts` lists the commands: `users`, `add-user`, `set-password`, `disable` and `enable`.

## Back up

```bash
docker compose exec branchmark node src/server/admin.ts backup /backup 7
```

This makes a new folder in `BACKUP_DIR` with every vault, its whole history, its trash, the accounts and the API tokens. The number is how many backups to keep. Leave it out to keep all.

- It is safe while Branchmark runs. Saves wait while their vault is copied, usually for a few seconds.
- The notes are ordinary files under `vaults`, readable without Branchmark.
- If a vault cannot be read, the others are still backed up, the command says which one is missing and ends with an error, and no older backup is removed.
- Nothing runs it for you. Schedule it, for example just before a nightly Kopia snapshot of `BACKUP_DIR`.
- Backups are not encrypted. They hold your notes, password hashes and token hashes. Keep a copy on another device.
- Copying the live vault and state folders with another tool can catch a change halfway. Copy a backup instead.

## Restore

Restoring only works into empty folders, so it cannot replace anything.

1. Stop Branchmark: `docker compose down`.
2. In `.env`, point `VAULT_DIR` and `STATE_DIR` at new, empty folders with the right owner. Keep the old ones until you are sure.
3. Rebuild from one backup: `docker compose run --rm --no-deps branchmark node src/server/admin.ts restore /backup/<name>`
4. Start it: `docker compose up -d`.

- The backup is checked first. A damaged one is refused.
- Everyone has to sign in again. API tokens work, including any you revoked after the backup was made, so look through them under Settings.
- A folder you had opened in place comes back inside the vault folder. Its original address is not touched.

To get back one note, use History or the trash in the app instead.

## Upgrade

1. Make a backup.
2. Get the new version, then run `docker compose up -d --build --pull always`.

The account database upgrades itself at the first start. An older version refuses a newer database, so going back means restoring the backup. The search index rebuilds itself.

Rebuild now and then even without a new version, to pick up fixes to Git and the system: `docker compose build --pull --no-cache`, then `docker compose up -d`.

## When something is wrong

`docker compose logs branchmark` names the cause. It never shows note text, passwords or tokens.

| What you see | What to do |
| --- | --- |
| The server stopped or lost power during a save | Nothing. The next start finishes or cancels the change. |
| "Changes made outside Branchmark need your decision" | Review them in the app. Deletions and more than 20 changes at once wait for you. |
| "An interrupted … needs your review" | Another program changed the same note at that moment, and the vault takes no changes until this is settled. Make a backup. Copy the note's present text somewhere. Stop Branchmark, move the file in `<state>/vaults/<id>/pending` elsewhere, and start it again. The note keeps what is on disk, and the difference is recorded as an outside change. |
| The disk is full | Saves are refused and saved notes stay whole. The editor keeps unsaved text in the browser. Free some space. |
| Search finds too little | Stop Branchmark, delete `<state>/vaults/<id>/search.sqlite` and start it again. |
| "Another Branchmark server is already using this state folder" | Two copies are running. Stop one. |
| "The repository has settings Branchmark does not allow" | The vault's `.git/config` has settings that could run programs. Remove the ones it names. |
| The account database is lost | Restore a backup. Without one, move the state folder away, start again, and open each vault folder as existing notes through `NOTES_DIR`. Trash and tokens are gone, history is not. |

## Limits

- **Not tested:** Safari, Firefox, phones, screen readers, a real power cut, and AI apps other than Claude Code and the standard MCP clients. The Intel and AMD version was tested only in emulation.
- **AI apps that need a sign-in page** instead of a token, such as ChatGPT and the Claude apps, cannot connect.
- **Other programs** may edit the same files. If one writes at the very moment Branchmark does, its change can be lost. The gap is a few milliseconds.
- **Links:** `[[Note]]` links are plain text. Moving a note warns about links that will break but does not change them.
- **Sizes:** notes open up to 2 MB. Added files can be up to 25 MB. A folder with over 100,000 items cannot be opened as a vault.
- **History keeps everything.** Deleting a note or picture does not free its space, and the trash cannot be emptied yet. A password saved in a note stays in history.
- **Empty folders** are not in Git. Backups and the trash do keep them.
- **In the app you cannot yet** remove a vault, manage users, share a vault or change a password.
- **Privacy:** notes are not encrypted on disk. Anyone who can read the vault folder can read them.
