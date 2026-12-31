# Branchmark

A self-hosted Markdown workspace. Notes stay ordinary files in ordinary folders, every save is a Git commit, and AI clients can read and edit them through MCP.

**Status:** the storage library works and is tested: saving, folders, moving, trash, history, restore and recording changes made by other programs, plus user accounts, private vaults and a one-tool MCP server. There is no app to open yet.

## Develop

You need Node.js 26.15.1 or newer and Git 2.41 or newer.

```bash
npm ci
npm run check   # types and all tests
```

Tests create temporary vaults and never touch your notes.

## Layout

| Path | Purpose |
| --- | --- |
| `src/server/auth/` | Users, passwords, vault access, API tokens |
| `src/server/vault/` | Creating and opening vaults, saving, folders, moving, trash, history, crash recovery, path checks |
| `src/server/git/` | Locked-down Git commands |
| `src/server/edits/` | Applying browser edits to original bytes |
| `src/server/mcp/` | MCP server |
| `docs/architecture-v0.3.md` | Original requirements |
| `docs/decisions.md` | What changed since, and test results |
