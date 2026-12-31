# Connect AI apps

AI apps read and edit notes through MCP, a standard way to give an AI tools. Each app signs in with an API token that you make in Branchmark. There is no sign-in page for AI apps (OAuth), so apps that insist on one, such as ChatGPT, cannot connect yet.

| App | Works? |
| --- | --- |
| Claude Code | Yes, tested |
| Claude on the web, desktop and phones | Should work with a token, not tested |
| Codex | Should work with a token, not tested |
| The OpenAI API, from your own program | Should work with a token, not tested |
| ChatGPT | [Not yet](#chatgpt) |

"Should work" means that the app's own documentation, read in December 2026, describes the kind of token Branchmark uses.

## Make a token

1. In Branchmark, open Settings, AI access, and choose **New API token**.
2. Name the app it is for. Its edits appear in History under that name.
3. Choose the vault, how long the token lasts (90 days unless you change it), and what the app may do: only read and search, also create and edit, or also move and delete.
4. Copy the token. It is shown once.

Make one token for each app, so that you can revoke one without the others.

Every app needs the same two things. Replace `notes.example.com` with your own address:

- Address: `https://notes.example.com/mcp`
- Header: `Authorization: Bearer <token>`

## Claude Code

```bash
claude mcp add --transport http branchmark https://notes.example.com/mcp --header "Authorization: Bearer <token>"
```

This also works with `http://localhost:8080/mcp` when both run on one computer.

## Claude

Claude connects from Anthropic's servers, not from your device, so Branchmark must be reachable from the internet on port 443. An address that works only at home or on a VPN is not enough.

Add a custom connector in Claude with the address above. Choose **API key** as the way to sign in, enter the token, and send it as **Authorization: Bearer**. If the window has **Request headers** instead, add `authorization` with the value `Bearer <token>`. On Team and Enterprise plans an owner adds the connector, and everyone who uses it shares that one token and what it can open.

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

**ChatGPT cannot connect to Branchmark yet.** For your own MCP server it offers OAuth or no authentication, and has no place for a token. Branchmark has no OAuth for AI apps, and never opens notes without a token. See [OpenAI's page on custom MCP servers](https://developers.openai.com/api/docs/guides/custom-mcp-server).

The `OIDC_` settings in `.env` do not change this. They let people sign in to the web app through a provider such as Pocket ID, and do nothing for AI apps.

## What an app can do

| Tool | What it does | Needs |
| --- | --- | --- |
| `list_tree` | Lists folders and notes | |
| `search_notes` | Searches names, headings, tags and text | |
| `read_note` | Reads a note, a section or some lines | |
| `create_note` | Makes a new note. Never replaces one | Editing |
| `edit_note` | Makes one small change to a note | Editing |
| `create_folder` | Makes an empty folder | Moving and deleting |
| `move_item` | Moves or renames a note or folder, and updates links to it | Moving and deleting |
| `delete_item` | Puts a note or folder in the trash | Moving and deleting |

- A token opens one vault. For another vault, make another token.
- An app with an editing token can change any note in that vault. Every change is in History and can be undone.
- Nothing an app deletes is gone. You can restore it from the trash, and only a person can empty the trash.
- An app has to look at what is in a folder before it can move or delete it. Folders with more than 200 files are left to you, in the web app.
- Tokens made before version 2.2 cannot move or delete. Make a new token to allow it.
- Changing your password does not stop tokens. Revoke them under Settings, AI access, where you can also see when each was last used.
- What an app reads goes to the company that runs its AI.

## When it does not connect

| What you see | What to do |
| --- | --- |
| 401, or "A valid API token is required" | The token is wrong, expired or revoked, or the word `Bearer` is missing before it. Make a new one if in doubt. |
| The app asks you to sign in, or looks for OAuth | It did not send the token. Check that it was entered as a header or API key. |
| The app cannot reach the server | Claude and the OpenAI API need an address that is open to the internet. |
| The app can read but not edit | The token is for reading only, or you may only read that vault. Make one for editing. |
