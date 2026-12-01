---
title: Cello chat drives the user's Claude Code through the Agent SDK
summary: Slice 0 of CEL-153 (2026-12-01). What the spike measured about running the board assistant on the Claude Agent SDK, and the decisions it settles: the Claude Code version floor, how to find and sign in `claude`, the environment, threads as SDK sessions, and the binary build.
---

# Cello chat drives the user's Claude Code through the Agent SDK (CEL-153)

Spike run on 2026-12-01 on Lucas's Mac, with `@anthropic-ai/claude-agent-sdk` 0.3.333, zod 4, `@modelcontextprotocol/sdk` 1.29.0,
Bun 1.4.4 and Claude Code 2.1.333 (plus 2.1.273, 2.1.274 and 2.1.325 downloaded from npm for the version floor).
The scratch code was thrown away. Calls used `model: "sonnet"`, `effort: "low"` and two fake tools; the live board was only read.

## What chat is

The desktop app runs `cello chat serve`, a child that drives the user's own installed `claude` through the Agent SDK.
The agent has nine board tools in an in-process MCP server and nothing else. Every change goes through the board's normal RPCs, as
"Cello chat". Chat is a board client, not an agent runner: it doesn't start, track or wake coding agents
([task-board-not-agent-runner.md](task-board-not-agent-runner.md)).

## Findings

| Question | Result |
| --- | --- |
| `canUseTool` gets `mcpServer` and `toolUseID` | Yes from Claude Code **2.1.274**: `{ name: "cello", source: "sdk" }`. 2.1.273 sends `toolUseID` but no `mcpServer`. The SDK changelog adds the field in 0.3.274. |
| `updatedInput` reaches the tool handler | Yes. The model asked for column `Done`; `canUseTool` returned `Todo`; the handler got `Todo`. |
| The handler knows its tool call | Yes, though undocumented: `extra._meta["claudecode/toolUseId"]` holds the same id `canUseTool` saw. Present in 2.1.274's binary too. |
| `verbatimPrompts` | Works. Off: `@secret.txt` attached the file and `/context` ran. On: neither. |
| `mcpServersDelivery` | Doesn't matter for us. With only an in-process server, 2.1.273 and 2.1.274 started and ran tools under the default `"initialize"`, which needs 2.1.326 only for stdio, SSE and HTTP servers. |
| `interrupt()` with a card open | `canUseTool`'s `signal` aborts about 15 ms later. The turn ends with `error_during_execution`; the next message works. |
| `interrupt()` during a tool call | The handler's `extra.signal` aborts about 1 ms later. The tool call is reported as rejected, whatever the handler does after. |
| `maxTurns` in streaming input | Counts per user message. With `maxTurns: 2`, the first message stopped at `error_max_turns`; the next two each used 2 turns and succeeded in the same query. |
| claude.ai connectors | Not testable here: Lucas's `claude` signs in through a gateway token, and connectors only load for a claude.ai login. With these options only `cello` loaded, even with `strictMcpConfig: false`. |
| Sign-in check before a message | `accountInfo()` answers in about 250 ms. It says `tokenSource: "none"` when there is no usable login. It does not prove a login works: a stale token still reports `ANTHROPIC_AUTH_TOKEN`. |
| A failed sign-in | Arrives on the first turn as an assistant message with `error: "authentication_failed"`, and a `result` whose subtype is **`success`**. |
| Logins in `settings.json` | `settingSources: []` skips them. Lucas's `claude` gets its token and base URL from `~/.claude/settings.json` `env`, so the plan's options gave `tokenSource: "none"` and a failed turn. Passing that `env` through the SDK's `settings` option worked. |
| The plan's env strip list | Not enough. Launched from a Claude Code session, the child kept `ANTHROPIC_AUTH_TOKEN` without its base URL and failed with `401 Invalid bearer token`. It also kept `CLAUDE_PID`, `CLAUDE_EFFORT` and `CLAUDE_AGENT_SDK_VERSION`. |
| Finding `claude` from a Finder launch | Simulated with launchd's environment (`env -i`, `PATH=/usr/bin:/bin:/usr/sbin:/sbin`). `zsh -lc` found `~/.local/bin/claude` in 90 ms. `zsh -ilc` took 0.5-1 s, and its `command -v claude` printed `claude`, because `.zshrc` defines a shell function of that name. |
| npm installs | Native too. By 2.1.150 (2.1.100 still shipped `cli.js`), the npm package's postinstall copies the native binary over `bin/claude.exe` (checked with a local install of 2.1.274: Mach-O). With `--ignore-scripts` it is a shell stub that exits with an error. |
| Threads: list | `listSessions({ dir })` lists only sessions started with that `cwd`. Two boards' folders never mixed. A folder name with spaces works. |
| Threads: titles | Claude Code titles a new session by itself (one session got "Read secret.txt spike file", from our `<board_context>`). `renameSession` replaces it, and `summary` follows. The `title` option on a new session skips the generated title. |
| Threads: resume | A new `claude` process with `resume` remembered a word from the old one. |
| Threads: deleted transcript | `getSessionMessages` returns `[]` (no throw). `resume` rejects `initializationResult()` with "No conversation found with session ID". A second `deleteSession` resolved. `deleteSession` leaves the empty project folder. |
| `snapshot.get` on Lucas's board | Estimated from CLI reads (`cello task list --status <each> --json`, `doc list`, `context`, per project): 3 projects, 414 tasks, about 0.93 MB of JSON. One `task list` of 160 tasks took 175 ms including process start. Under the 2 MB and 1 s limits. |
| Tokens per turn | A fresh session with a 25-word system prompt and two small tools took 1,020 input tokens for "Reply with just: hi", so Claude Code adds about 850 of its own. A question with two tool calls: 6 input, 1,287 cache write, 2,304 cache read, 133 output. Expect about 3,500 tokens before the conversation with the plan's prompt and nine tools, mostly cached. |
| SDK inside `bun build --compile` | Works. The compiled `cello chat serve` started `claude` 2.1.333 and listed the `cello` server. No platform package went in. |
| Binary size | 97.5 MB before, 99.1 MB with the SDK, zod and the MCP SDK (+1.6 MB). |
| `cello --version` start time | 69-72 ms before. With the SDK behind a dynamic `import()`: 93-97 ms (+25 ms), because a single-file bundle still parses it. With `--splitting`: 69 ms (+0). 20 interleaved runs per binary, twice. |

## Decisions

- **Claude Code floor: 2.1.274.** It is the first version that sends `mcpServer`. `verbatimPrompts` needs 2.1.248. Read the version from
  `claude --version`: `initializationResult().claude_code_version` is missing before about 2.1.325.
- **One binary.** The SDK costs 1.6 MB and no start time once `apps/cli/scripts/build.ts` passes `--splitting` to `bun build --compile`.
  `chat serve` stays in `cello`.
- **Environment.** Strip every `ANTHROPIC_*` and every `CLAUDE*` variable except `CLAUDE_CONFIG_DIR`, then set
  `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` and `CLAUDE_AGENT_SDK_CLIENT_APP`. Pass the `env` and `apiKeyHelper` of the user's
  `settings.json` (in `$CLAUDE_CONFIG_DIR`, else `~/.claude`) through the `settings` option, with `disableClaudeAiConnectors: true`.
  That is how the user's `claude` signs in everywhere else; hooks, permissions, plugins and MCP servers stay out.
- **Finding `claude`.** Ask the login shell for `$PATH` only (`-lc`, then `-ilc`) and look `claude` up in it ourselves. Never use the
  output of `command -v`. Then check the fixed folders. Every supported install is a native binary, so there is no `node` path to handle.
- **Sign-in status.** `signed-out` when `accountInfo()` has `tokenSource: "none"` and no `apiKeySource`. Otherwise `ready`, until a turn
  returns `error: "authentication_failed"` on an assistant message, which sets `signed-out` whatever the result's subtype says.
- **`maxTurns: 15`**, per user message. A trip ends that turn only.
- **Approval record.** Claim it by `_meta["claudecode/toolUseId"]` when present, by tool and input otherwise. The input match stays as the
  fallback, since the field is undocumented.
- **Thread titles.** Start a new thread's query on its first Send with `title` set to the user's text (60 characters), so no generated
  title reads `<board_context>`. `renameSession` handles renames.
- **Resume failure** is `initializationResult()` rejecting. Then `getSessionMessages` decides read-only (messages) or expired (`[]`).
  Deleting an already deleted thread is not an error.
- **No `context.workspace` RPC.** `snapshot.get` is small and fast enough.
- **Every SDK upgrade and floor change** re-runs the smoke test. It also checks that `mcpServerStatus()` lists only `cello`, which needs
  no message.

## Divergence from SPEC's MCP plan

SPEC plans one MCP server on `effect/ai`, served at `/mcp` with schemas from the Effect contract. The SDK's `tool()` takes only zod
shapes, so chat's tools use zod, and only `apps/cli/src/chat/tools.ts` imports it. Handlers decode, call one `TaskActions` method and
map errors. When `/mcp` exists, chat connects to it and these definitions go.

## Not proven here

- claude.ai connectors with a claude.ai login (none on this Mac). The setting stays, and the smoke test checks the server list.
- What `accountInfo()` returns for a working claude.ai login. A failed first turn still sets `signed-out`.
- An nvm-installed `claude`. It sits on a PATH set in `.zshrc`, which `-ilc` reads.
- `snapshot.get` itself: the size is an estimate from CLI reads, and other workspaces may exist.
