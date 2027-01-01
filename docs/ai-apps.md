# Connect AI apps

AI apps read and edit notes through MCP, a standard way to give an AI tools. The address is `https://notes.example.com/mcp`, with your own address in place of `notes.example.com`. There are two ways to let an app in:

- **Sign in (OAuth).** Give the app only the address. It opens a Branchmark page where you sign in and choose a vault, what the app may do, and for how long.
- **An API token.** Make one in Branchmark and give it to the app. This is for apps and programs that cannot open a sign-in page.

| App | Sign in | API token |
| --- | --- | --- |
| Claude Code | Should work, not tested | Yes, tested |
| Claude on the web, desktop and phones | Should work, not tested | Should work, not tested |
| ChatGPT | Should work, not tested | No, ChatGPT has no place for one |
| Codex | Not checked | Should work, not tested |
| The OpenAI API, from your own program | No | Should work, not tested |

"Should work" means that it follows the app's own documentation, read in December 2026. Signing in was tested with the official MCP client library, and Branchmark recognizes the descriptions that Claude, Claude Code and ChatGPT publish of themselves.

## Sign in from an app

1. Add an MCP server or custom connector in the app, with your address ending in `/mcp`. Leave out any client ID, secret or header.
2. The app opens a Branchmark page. Sign in if it asks you to.
3. Check who is asking. The page names the site that the app belongs to, such as `claude.ai` or `chatgpt.com`. Only go on if you started this yourself.
4. Choose the vault, what the app may do, and when the connection ends (90 days unless you change it). Then choose **Allow**.

The connection is listed under Settings, AI access, where you can end it at any time. For another vault, connect again.

- The address in the app must start with exactly your `BASE_URL`. Another name from `ALLOWED_HOSTS` does not work for signing in.
- Branchmark looks up who an app is on the app's own site, so the server needs to reach the internet.
- Apps that can only register themselves with the server (Dynamic Client Registration) cannot sign in. Use a token for those.

## Make a token

1. In Branchmark, open Settings, AI access, and choose **New API token**.
2. Name the app it is for. Its edits appear in History under that name.
3. Choose the vault, how long the token lasts (90 days unless you change it), and what the app may do: only read and search, also create and edit, or also move and delete.
4. Copy the token. It is shown once.

Make one token for each app, so that you can revoke one without the others.

Every app needs the same two things:

- Address: `https://notes.example.com/mcp`
- Header: `Authorization: Bearer <token>`

## Claude Code

To sign in, add the address, then run `/mcp` in Claude Code and choose Branchmark:

```bash
claude mcp add --transport http branchmark https://notes.example.com/mcp
```

With a token:

```bash
claude mcp add --transport http branchmark https://notes.example.com/mcp --header "Authorization: Bearer <token>"
```

This also works with `http://localhost:8080/mcp` when both run on one computer.

## Claude

Claude connects from Anthropic's servers, not from your device, so Branchmark must be reachable from the internet on port 443. An address that works only at home or on a VPN is not enough.

Add a custom connector in Claude with the address above. To sign in, leave the other settings as they are and choose **Connect**. To use a token instead, choose **API key** as the way to sign in, enter the token, and send it as **Authorization: Bearer**. If the window has **Request headers** instead, add `authorization` with the value `Bearer <token>`. On Team and Enterprise plans an owner adds the connector, and everyone who uses it shares that one token and what it can open.

Claude's own steps: [Authenticate with request headers](https://claude.com/docs/connectors/custom/remote-mcp#authenticate-with-request-headers).

## Codex

Put the token in an environment variable named `BRANCHMARK_TOKEN`, and add this to `~/.codex/config.toml`:

```toml
[mcp_servers.branchmark]
url = "https://notes.example.com/mcp"
bearer_token_env_var = "BRANCHMARK_TOKEN"
```

OpenAI's own steps: [Model Context Protocol](https://developers.openai.com/codex/mcp).

## The OpenAI API

This is for programs you write with an OpenAI API key. It does not connect the ChatGPT app. OpenAI's servers make the connection, so Branchmark must be reachable from the internet.

Add this to `tools` in a Responses API request, with the Branchmark token in `authorization`:

```json
{
  "type": "mcp",
  "server_label": "branchmark",
  "server_url": "https://notes.example.com/mcp",
  "authorization": "<token>"
}
```

OpenAI's own steps: [MCP servers](https://developers.openai.com/api/docs/guides/tools-connectors-mcp).

## ChatGPT

ChatGPT connects from OpenAI's servers, so Branchmark must be reachable from the internet. Add your address as a custom MCP server, and choose OAuth. It then opens the sign-in page described above. ChatGPT cannot use an API token. Which plans can add a custom server is up to OpenAI: see [OpenAI's page on custom MCP servers](https://developers.openai.com/api/docs/guides/custom-mcp-server).

The `OIDC_` settings in `.env` are something else. They let people sign in to Branchmark through a provider such as Pocket ID. If you use that, it also works on the page that an app opens.

## What an app can do

| Tool | What it does | Needs |
| --- | --- | --- |
| `list_tree` | Lists folders and notes | |
| `search_notes` | Searches names, headings, tags and text | |
| `read_note` | Reads a note, a section or some lines | |
| `get_note_outline` | Lists a note's headings, with where each section is and how long, without the text | |
| `get_note_links` | Lists what a note links to and which notes link to it, with those lines | |
| `recent_changes` | Lists what was created, edited, moved or deleted, in the whole vault or one folder, and since when you like | |
| `get_note_history` | Lists one note's changes, also from before it was renamed | |
| `compare_revisions` | Shows what changed in a note between two points in its history, or since one of them | |
| `create_note` | Makes a new note. Never replaces one | Editing |
| `edit_note` | Makes one small change to a note | Editing |
| `restore_revision` | Puts a note back to how it was at a point in its history, as a new change. Brings back a deleted note too | Editing |
| `create_folder` | Makes an empty folder | Moving and deleting |
| `move_item` | Moves or renames a note or folder, and updates links to it | Moving and deleting |
| `delete_item` | Puts a note or folder in the trash | Moving and deleting |

- An app can open one vault. For another vault, connect it again or make another token.
- An app that may edit can change any note in that vault. Every change is in History and can be undone.
- An app that may only read can also read the vault's history. That includes older versions of notes, and notes that were deleted.
- An app can put a whole note back to an older version only if it knows the note as it is now. What it replaces stays in History. A deleted note that an app brings back this way also stays in the trash, until you empty it.
- When an app changes something, it can add a short note that says why. The note is kept in the Git commit, and other apps see it in the history. The web app does not show it yet.
- Several saves of one note within 30 minutes of each other are listed as one change, unless one of them says why it was made.
- Nothing an app deletes is gone. You can restore it from the trash, and only a person can empty the trash.
- An app has to look at what is in a folder before it can move or delete it. Folders with more than 200 files are left to you, in the web app.
- Tokens made before version 2.2 cannot move or delete. Make a new token to allow it.
- Changing your password does not stop tokens or connections. End them under Settings, AI access, where you can also see when each was last used.
- What an app reads goes to the company that runs its AI.

## When it does not connect

| What you see | What to do |
| --- | --- |
| 401, or "Sign in, or send a valid API token" | The token is wrong, expired or revoked, or the word `Bearer` is missing before it. Make a new one if in doubt. |
| The app asks you to sign in, although you gave it a token | It did not send the token. Check that it was entered as a header or API key. |
| "This app can't be connected" | The page says why. Start again in the app. If it keeps happening, use a token. |
| The app asks you to connect again | The connection reached its end, was ended in Settings, or was not used for 90 days. |
| The app cannot reach the server | Claude, ChatGPT and the OpenAI API need an address that is open to the internet. |
| ChatGPT lists notes, but reading one gives `{}` | A fault in ChatGPT that Branchmark up to 2.3.1 runs into. Upgrade to a newer version. |
| The app can read but not edit | The token is for reading only, or you may only read that vault. Make one for editing, or connect again and choose editing. |
