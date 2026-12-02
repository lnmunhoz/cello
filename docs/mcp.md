---
title: Cello over MCP
summary: Cello's 28 MCP tools and the two ways to reach them, `cello mcp` over stdio and the board's /mcp over HTTP. Setup for Claude Code, Codex, T3 Code and mcpproxy, the tool list, what stays in the CLI, and who a change is credited to.
---

# Cello over MCP

Cello's MCP tools let an agent read and change the board without a shell. They cover every board action the `cello` CLI has, and answer with the same text and the same `--json` shape. An agent with a shell can keep using the CLI. The tools are for agents without one, and for agents behind mcpproxy.

## The two doors

The same 28 tools are served in two ways. Both go through the board's RPCs, as every `cello` command does.

```mermaid
flowchart TD
  A["Claude Code, Codex or T3 Code<br/>on the Mac"] -->|"stdio"| M["cello mcp<br/>a child of the agent"]
  M -->|"the CLI's connection: cello remote, token, pinned root"| B["The board's server"]
  P["mcpproxy on the box"] -->|"Streamable HTTP + Bearer token"| H["/mcp on the board's server"]
  H --> B
```

- **`cello mcp`** runs as a child of the agent and talks over stdin and stdout. It connects like any `cello` command: the local board, or the one `cello remote` points at, with its token and pinned root. A call without `project` is about the working folder's project.
- **`/mcp`** is on the board's server, over Streamable HTTP. It is for a client that can't start `cello` itself, such as mcpproxy on the box. The board's token and allowed hosts guard it, as they guard every other route.

## Setup

### Over stdio

Add it once per agent:

- **Claude Code:** `claude mcp add cello -- cello mcp`
- **Codex:** `codex mcp add cello -- cello mcp`
- **T3 Code:** under `mcpServers` in `~/.t3/userdata/settings.json`, add `"cello": { "command": "cello", "args": ["mcp"] }`.

### Over HTTP, through mcpproxy

Add the board as an upstream server in mcpproxy's config, with the board's token in place of `<token>`:

```json
{
  "name": "cello",
  "url": "https://cello.box/mcp",
  "protocol": "streamable-http",
  "headers": { "Authorization": "Bearer <token>" },
  "enabled": true
}
```

- **The token** is the board's `CELLO_SERVER_TOKEN`, the one the CLI uses. It sits in mcpproxy's config on the box, next to the other tokens mcpproxy holds.
- **The address** is the board's allowed host (`CELLO_ALLOWED_HOSTS`). The board answers 403 to any other `Host`, so `127.0.0.1:8113` doesn't work. mcpproxy has to trust Caddy's root certificate to reach `https://cello.box`.
- **The tools carry MCP annotations** (`readOnlyHint`, `destructiveHint`), so mcpproxy files each one under `call_tool_read`, `call_tool_write` or `call_tool_destructive` by itself.

## The tools

| Tool | CLI command it covers | Kind |
|---|---|---|
| `cello_context` | `context` | read |
| `cello_search` | `search` | read |
| `cello_related` | `related` | read |
| `task_list` | `task list` | read |
| `task_get` | `task get` | read |
| `task_create` | `task create`, one or more tasks | write |
| `task_update` | `task edit`, `task move`, `task label`, as a batch | write |
| `task_comment` | `task comment`, with files | write |
| `task_react` | `task react` | write |
| `task_archive` | `task archive` | destructive |
| `task_unarchive` | `task unarchive` | write |
| `comment_update` | `comment edit`, your own comments only | write |
| `comment_delete` | `comment delete`, your own comments only | destructive |
| `activity_list` | `activity` | read |
| `label_list` | `label list` | read |
| `label_save` | `label create`, `label update` | write |
| `label_archive` | `label archive` | destructive |
| `milestone_list` | `milestone list`, `milestone show` | read |
| `milestone_save` | `milestone create`, `milestone edit` | write |
| `milestone_close` | `milestone close`, `milestone reopen` | write |
| `column_save` | `column create`, `column edit` (`column list` is in `cello_context`) | write |
| `column_delete` | `column delete` | destructive |
| `project_save` | `project create`, `project edit` | write |
| `workspace_save` | `workspace create` | write |
| `doc_list` | `doc list`, and `doc history` with `slug` | read |
| `doc_get` | `doc get` | read |
| `doc_publish` | `doc publish` | write |
| `doc_archive` | `doc archive` | destructive |

The server's instructions give the agent the workflow in short. The text of `cello guide` is the `cello://guide` resource. How each tool answers and fails is in [cli.md](cli.md) ("Tools for agents over MCP").

### What stays in the CLI

- **`init`, `start`, `service`, `remote`, `backup`, `restore` and `builds`** act on a machine, not on the board.
- **`open`** brings the desktop app forward. Every tool result carries the `cello://` link instead, for the agent to put in its reply.
- **`--json`** has no tool field, because every tool answers with the text and the `--json` shape both.
- **`--body-file`** has no tool field either. A tool takes the text itself.

`apps/cli/src/mcpParity.test.ts` checks this list. A new CLI command fails that test until it has a tool or a reason to stay in the CLI.

## What an agent can do

An agent with these tools can change anything a `cello` command can. Five tools are marked destructive, and they differ in what you can undo:

| Tool | Can you undo it? |
|---|---|
| `task_archive` | Yes. `task_unarchive` brings the task back. |
| `comment_delete` | Only by restoring a backup. An agent can delete only its own comments. |
| `column_delete` | Only by restoring a backup. Its tasks went to the `moveTo` column, which a column with tasks needs. |
| `doc_archive` | Yes. Publishing the page again brings it back, and its link keeps working meanwhile. |
| `label_archive` | Only by restoring a backup. The label's name stays taken. |

Every agent behind mcpproxy is credited "via mcpproxy", so the activity log can't tell you which agent archived something. If that matters, set mcpproxy to ask you before it runs `call_tool_destructive` on the `cello` server.

## Who a change is credited to

A tool call's arguments never name the caller. Each door works it out once, from something the agent can't type into a call:

- **`cello mcp`** credits changes as any `cello` command does, from the environment the agent started it in: "Claude Code · T3 Code", "Codex".
- **`/mcp`** credits each session to the client that opened it, by the `clientInfo.name` the client sent in its `initialize` request: "via mcpproxy" for mcpproxy, "via <name>" for any other client. Two sessions open at once are credited separately.

Every agent behind mcpproxy reaches `/mcp` as the same client, so the board's activity shows "via mcpproxy", not the agent's name. This was accepted when the design was settled.

## Where the doors differ

| | `cello mcp` | `/mcp` |
|---|---|---|
| Source of a change | the agent's environment | "via" plus the client's name |
| A call without `project` | the working folder's project | refused: pass `project` |
| A file by `path` | read from the folder `cello mcp` started in, never a dotfile or a dot-folder's file; refused when that folder is `/` or holds the home folder | refused: send `data` (base64) with a `name` |
| Uploads | POST /uploads, as the CLI sends them | straight to the board's upload store |
| Links | the board `cello` connects to | `https://` plus the first allowed host, else `http://127.0.0.1:<port>` |
| A request with an `Origin` header | not applicable | refused with 403 |
| Largest request | no limit; each file is capped | 413 over the file cap as base64 plus 64 KiB |
