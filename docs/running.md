# Running Branchmark

Commands are run in the folder that holds `compose.yaml`. That file and `.env` are all the server needs. The image `ghcr.io/apharp/branchmark` is for Intel, AMD and ARM.

## Set up

The [quick start](../README.md#quick-start) has the commands for these steps, and says where to put notes you already have.

You need Docker and an HTTPS address. For one computer only, use `BASE_URL=http://localhost:8080` and skip the proxy.

1. Copy `.env.example` to `.env` and fill it in.
2. Create the vault, state, notes and backup folders. They must belong to the user in `APP_UID` and `APP_GID`. Docker makes missing folders as root, and Branchmark then cannot write to them.
3. Start it: `docker compose up -d`. From a copy of the source, `docker compose up -d --build` builds the image instead.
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

AI apps connect to `https://notes.example.com/mcp` with an API token from Settings, AI access. [Connect AI apps](ai-apps.md) covers each app.

### Users and sharing

Administrators add people under Settings, Users, and can reset a password or switch an account off there. Everyone changes their own password under Settings, Account.

- Each vault has one owner. The owner shares it under Settings, Vaults, for reading only or for editing. Sharing covers the whole vault and its history, not single folders.
- Taking someone out of a vault ends their API tokens for it too.
- On the Server page, an administrator sees who owns each vault and whether it works. Names of vaults they cannot open are left out, and so are the notes.
- Removing a vault only takes it out of the app. Its files stay where they are, and its owner can put it back.

If nobody can sign in, use the server command: `docker compose exec branchmark node src/server/admin.ts` lists `users`, `add-user`, `set-password`, `disable` and `enable`.

### Single sign-on

Any OpenID Connect provider should work. It was made with Pocket ID in mind and has been tested only against a test provider.

1. In the provider, add a client with the callback address `https://notes.example.com/api/oidc/callback`. Make it a public client with PKCE if you can, because that needs no secret.
2. In `.env`, fill in the settings below.
3. Restart with `docker compose up -d`.
4. Each person signs in once with their password and connects the provider under Settings, Account.

For example, with Pocket ID at `id.example.com`:

```bash
OIDC_ISSUER=https://id.example.com
OIDC_CLIENT_ID=the-client-id-from-the-provider
OIDC_CLIENT_SECRET=
OIDC_NAME=Pocket ID
```

- **`OIDC_ISSUER`** is the provider's full address, including `https://`. A host name alone, such as `id.example.com`, is refused and Branchmark does not start. Plain `http://` works only for localhost.
  - It is the provider's address, not Branchmark's.
  - Some providers have a path in it, such as `https://id.example.com/realms/home` for Keycloak. Keep the path, and copy a slash at its end exactly as the provider has it.
  - Leave out `/.well-known/openid-configuration`. Branchmark adds that itself.
  - To check it, open `<OIDC_ISSUER>/.well-known/openid-configuration` in a browser. The page shows a value called `issuer`, and that is what belongs here.
  - Both your browser and the Branchmark container must be able to reach it.
- **`OIDC_CLIENT_ID`** is what the provider shows for the client you added. Set it and `OIDC_ISSUER` together, or leave both empty to turn single sign-on off.
- **`OIDC_CLIENT_SECRET`** is only for a client that has one. Leave it empty for a public client.
- **`OIDC_NAME`** is what the sign-in button calls the provider.

A stranger with an account at the provider gets no access, because accounts are never made or matched automatically. Passwords keep working, so a broken provider cannot lock you out. Switching someone off at the provider does not end their sessions here. Switch them off in Branchmark too.

### A copy in a private Git repository

Each vault can send its history to a repository of its own, on GitHub, Forgejo or any Git server with SSH.

1. Make an empty, private repository, without a README.
2. In Settings, Vaults, open the vault and choose "Set up a copy". It shows a key.
3. Add that key to the repository as a deploy key with write access.
4. Enter the repository's SSH address.

New saves are sent within about half a minute. Branchmark never overwrites or deletes anything there, and never brings changes back from it. If it cannot send, saving goes on, and Settings shows why.

- **What the copy holds:** notes, files Git tracks, and their whole history. Everything ever saved is sent, including text you deleted since.
- **What it leaves out:** accounts, sharing, API tokens, the trash's list, empty folders, and files Git ignores. For those you need a backup, described below.
- **To recover from it:** clone the repository into `NOTES_DIR` and open that folder in the app as existing notes. History comes with it.
- GitHub refuses files over 100 MB. Branchmark's own limit is 25 MB.

## Back up

### Every night

An administrator can turn on nightly backups under Settings, Server, and choose the time and how many to keep. They go to `BACKUP_DIR`. The first one is made at once, so that a mistake shows straight away.

- If the server is off at that time, the backup is made when it is on again.
- When one fails, administrators see a notice in the app, and it is tried again every hour.
- Only older nightly backups are deleted. Ones made with the command below stay until you remove them.
- Without Docker, set `BACKUP_TO` to an existing folder outside the vaults and the state folder. An older `compose.yaml` needs the line `BACKUP_TO: /backup` under `environment`.

### By hand

```bash
docker compose exec branchmark node src/server/admin.ts backup /backup 7
```

This makes a new folder in `BACKUP_DIR` with every vault, its whole history, its trash, the accounts and the API tokens. The number is how many backups to keep, nightly ones included. Leave it out to keep all.

- It is safe while Branchmark runs. Saves wait while their vault is copied, usually for a few seconds.
- The notes are ordinary files under `vaults`, readable without Branchmark.
- If a vault cannot be read, the others are still backed up, the command says which one is missing and ends with an error, and no older backup is removed.
- If another program copies `BACKUP_DIR` elsewhere, such as Kopia, let it run after the nightly backup.
- Backups are not encrypted. They hold your notes, password hashes and token hashes. Keep a copy on another device.
- The keys for Git copies are left out. After restoring, turn each copy off and set it up again.
- Copying the live vault and state folders with another tool can catch a change halfway. Copy a backup instead.

## Restore

Restoring only works into empty folders, so it cannot replace anything.

1. Stop Branchmark: `docker compose down`.
2. In `.env`, point `VAULT_DIR` and `STATE_DIR` at new, empty folders with the right owner. Keep the old ones until you are sure.
3. Rebuild from one backup: `docker compose run --rm --no-deps branchmark node src/server/admin.ts restore /backup/<name>`
4. Start it: `docker compose up -d`.

- The backup is checked first. A damaged one is refused.
- Everyone has to sign in again. API tokens work, including any you revoked after the backup was made, so look through them under Settings. AI apps that were connected by signing in may have to be connected again.
- A folder you had opened in place comes back inside the vault folder. Its original address is not touched.

To get back one note, use History, Recent changes or the trash in the app instead.

## Upgrade

1. Make a backup.
2. If `.env` names a `VERSION`, change it. Then run `docker compose pull` and `docker compose up -d`. If you build it yourself, get the new source and run `docker compose build --pull` instead of the first command.

From 2.1 to 2.2, download `compose.yaml` again as well, or add `BACKUP_TO: /backup` under `environment` in yours. Without it everything else works, but nightly backups cannot be turned on. API tokens you already have keep working, and cannot move or delete. For that, make a new one.

The account database upgrades itself at the first start. An older version refuses a newer database, so going back means restoring the backup. The search index rebuilds itself.

If you build it yourself, rebuild now and then even without a new version, to pick up fixes to Git and the system: `docker compose build --pull --no-cache`, then `docker compose up -d`.

## When something is wrong

`docker compose logs branchmark` names the cause. It never shows note text, passwords or tokens.

| What you see | What to do |
| --- | --- |
| The server stopped or lost power during a save | Nothing. The next start finishes or cancels the change. |
| "Changes made outside Branchmark need your decision" | Review them in the app. Deletions and more than 20 changes at once wait for you. See [Edit notes in other programs](outside-edits.md#changes-that-wait-for-you). |
| "An interrupted … needs your review" | Another program changed the same note at that moment, and the vault takes no changes until this is settled. Make a backup. Copy the note's present text somewhere. Stop Branchmark, move the file in `<state>/vaults/<id>/pending` elsewhere, and start it again. The note keeps what is on disk, and the difference is recorded as an outside change. |
| A Git copy has a problem | Settings shows the cause. Branchmark keeps trying, at least once an hour, and "Send now" tries at once. |
| The disk is full | Saves are refused and saved notes stay whole. The editor keeps unsaved text in the browser. Free some space. |
| Search finds too little | Stop Branchmark, delete `<state>/vaults/<id>/search.sqlite` and start it again. |
| "Another Branchmark server is already using this state folder" | Two copies are running. Stop one. |
| "The repository has settings Branchmark does not allow" | The vault's `.git/config` has settings that could run programs. Remove the ones it names. |
| The account database is lost | Restore a backup. Without one, move the state folder away, start again, and open each vault folder as existing notes through `NOTES_DIR`. Trash and tokens are gone, history is not. |

## Limits

- **Not tested:** Safari, Firefox, phones, screen readers, a real power cut, and AI apps other than Claude Code and the standard MCP clients.
- **AI apps** can connect by signing in or with a token, but not every app can do either. See [Connect AI apps](ai-apps.md).
- **Other programs** may edit the same files. If one writes at the very moment Branchmark does, its change can be lost. The gap is a few milliseconds.
- **Links:** a move or rename in Branchmark updates links in other notes. A move by another program does not, but Broken links in the vault menu lists what stopped working. Notes over 2 MB are not checked.
- **Sizes:** notes open up to 2 MB. Added files can be up to 25 MB. A folder with over 100,000 items cannot be opened as a vault.
- **History keeps everything.** Deleting a note or picture does not free its space, and neither does emptying the trash. A password saved in a note stays in history, and in any Git copy. Only files Git never held are gone for good, and the app names them first.
- **Empty folders** are not in Git. Backups and the trash do keep them.
- **Saving:** notes save after a minute without typing, or only when you save if you choose that. Until then edits are in that browser only, so an AI or another device can change the same note first. The app then asks you which version to keep.
- **Privacy:** notes are not encrypted on disk. Anyone who can read the vault folder can read them.
