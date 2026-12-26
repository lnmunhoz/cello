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
The agent has nine board tools (five reads, four writes) in an in-process MCP server, plus the user's own MCP servers that
they switched on in Settings (below), and nothing else. Every change goes through the board's normal RPCs, as
"Cello chat". Chat is a board client, not an agent runner: it doesn't start, track or wake coding agents
([task-board-not-agent-runner.md](task-board-not-agent-runner.md)).

## Findings

| Question | Result |
| --- | --- |
| `canUseTool` gets `mcpServer` and `toolUseID` | Yes from Claude Code **2.1.274**: `{ name: "cello", source: "sdk" }`. 2.1.273 sends `toolUseID` but no `mcpServer`. The SDK changelog adds the field in 0.3.274. |
| `allowedTools` and `canUseTool` | An `allowedTools` entry runs the tool without calling `canUseTool`, so the `source` check never sees it. SDK 0.3.333 warns about this on stderr (`CLAUDE_SDK_CAN_USE_TOOL_SHADOWED`). Chat sets no `allowedTools`; `canUseTool` lets the reads through. |
| A missing `cwd` | `claude` won't start in a folder that isn't there, and the SDK reports it as a native binary that "exists but failed to launch". Chat creates the board's folder first. |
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
| How `settings` reaches `claude` | As `--settings '<json>'` on its command line (SDK 0.3.333, `sdk.mjs`), which `ps` shows to every process. `sdk.mjs` also has `settingsDelivery: "initialize"` (over stdin), but `sdk.d.ts` doesn't declare it, so chat doesn't rely on it. |
| What `system/init` lists | `tools`, `mcp_servers`, `skills`, `plugins` and (optional) `agents`. No hooks field, so loaded hooks can't be checked there; `disableAllHooks` is the guard. |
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
- **Environment.** Strip every `ANTHROPIC_*`, every `CLAUDE*` variable except `CLAUDE_CONFIG_DIR`, every `CELLO_*`, `DEBUG` and
  `DEBUG_CLAUDE_AGENT_SDK`, then set `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` and `CLAUDE_AGENT_SDK_CLIENT_APP`. The string values of the
  user's `settings.json` `env` (in `$CLAUDE_CONFIG_DIR`, else `~/.claude`) go into the child's environment, minus `CELLO_*` and the
  debug switches: they hold tokens, and `settings` is on the command line. `settings` carries only `apiKeyHelper` (a command, not a
  secret) and the lockdown switches (`disableClaudeAiConnectors`, `disableAllHooks`, no claude.ai plugin or skill sync, no bundled
  skills). That is how the user's `claude` signs in everywhere else; hooks, permissions and plugins stay out, and the user's MCP servers come
  in only as the CEL-241 section below says.
- **Lockdown check.** A `system/init` that lists any tool outside `mcp__cello__` and the user's servers chat passed, any skill, or any plugin that isn't built in,
  ends the session with an error before it answers. Claude Code 2.1.333 loads part of itself whatever the options, so that
  passes: its built-in agents (claude, Explore, general-purpose, Plan, statusline-setup), which only a tool could start, and
  its built-in plugins (`path: "builtin"`: cc-plugin-agents-md, -telemetry, -privacy, -plugin-authoring, -verbs), whose
  hooks `disableAllHooks` turns off and whose tools, skills or servers the check and the smoke test would show. `tools: []`, `disallowedTools` (every built-in name in the binary), `skills: []`,
  `--disable-slash-commands` and `permission_policy: "always_ask"` on cello's tools keep it from happening.
- **Finding `claude`.** Ask the login shell for `$PATH` only (`-lc`, then `-ilc`), printed between two marker lines so a `.zshrc` that
  prints anything can't pass for it, and look `claude` up in it ourselves. Never use the output of `command -v`. Then check the fixed folders. Every supported install is a native binary, so there is no `node` path to handle.
- **Sign-in status.** `signed-out` when `accountInfo()` has `tokenSource: "none"` and no `apiKeySource`. Otherwise `ready`, until a turn
  returns `error: "authentication_failed"` on an assistant message, which sets `signed-out` whatever the result's subtype says. Each
  check asks a fresh probe query (the live one only knows the sign-in it started with), with 10 s to answer. A claude that is gone,
  too old or doesn't answer also closes the chat's live query.
- **How a turn ends.** Every end but `done` and `stopped` comes with an `error` event that says why: the panel's reducer keeps no
  reason. A `success` result with `is_error` counts as an error; an assistant message without `error` clears an earlier one.
- **`maxTurns: 15`**, per user message. A trip ends that turn only.
- **Approval record.** Claim it by `_meta["claudecode/toolUseId"]` when present, by tool and input otherwise. The input match stays as the
  fallback, since the field is undocumented.
- **Thread titles.** Start a new thread's query on its first Send with `title` set to the user's text (60 characters), so no generated
  title reads `<board_context>`. `renameSession` handles renames.
- **Resume failure** is `initializationResult()` rejecting. Then `getSessionMessages` decides read-only (messages) or expired (`[]`).
  Deleting or renaming a thread the SDK can't find (it throws "not found": a chat not started yet, or a pruned transcript) is done,
  not an error. A rename before the first message becomes the title it starts with.
- **No `context.workspace` RPC.** `snapshot.get` is small and fast enough.
- **The desktop bridge (slice 3).** ChatHost in Electron main runs the child and folds every event into the chat's state.
  A page catches up by asking for it (`celloDesktop.chat.snapshot()`, an IPC invoke) after it starts listening, rather
  than main pushing a `snapshot` on each load: the invoke's answer comes after every event sent before it, so events
  a page missed are in it and those after it fold onto it. A board switch resets the state (`snapshot` of the empty
  one): the old board's threads aren't the new one's.
  A new child (after a crash, or chat off and on) starts a new session, so ChatHost opens the thread on screen in it
  (`openThread`) before anything else; if that fails, the conversation leaves the screen rather than show one claude
  no longer has. A Send the child never answered is cut off by its exit, reported as `child-exited`.
- **Writes (slice 5).** Every write call gets a card. `canUseTool` checks the input against the tool's schema and queues the call,
  in the order calls came. Its card is built only when it reaches the front, and after an approval only once that write finished, so
  a second change to a task shows the first one's result (`preview.ts`: `task.get` per key, names resolved, under the same deadlines
  as the writes). A name that matches nothing, or a change the board would refuse (a closed milestone, a parent in another project,
  a label both added and removed, a key twice), refuses the call with that sentence and shows no card. A label the task already has
  is dropped from the card and the call. A comment or new description shows its whole text and every link in it. Approved, the
  input with only the checked rows goes back as `updatedInput` (a create names the project the card showed) and is recorded for
  the handler with the command id base `chat:<sessionId>:<toolUseID>`, the versions the card showed and the turn's signal. A
  handler with no record, or one already claimed, refuses ("This change wasn't approved."). A replay of the same call reuses its
  command ids, so the board returns its receipts and writes nothing twice. Stop, the turn ending, a thread switch and the child's stdin closing
  close every card, abort the turn's signal (so an approved write stops before its next RPC even if the SDK leaves its handler
  running) and drop approvals not yet claimed. ChatHost sends `stop` when the window closes with a card open, and a `decide` deny
  for the open card before it closes stdin.
- **Deadlines.** 10 s for each RPC to answer and no new RPC after 90 s, under the SDK's 120 s per tool call. Either one stops the
  batch with "KEY may or may not have changed. Read it with task_get before trying again." Stop lets the running RPC finish and
  starts no other; the rest of the batch is reported as not run.
- **`expectedVersion` on `task.setLabels` and `task.setMilestone`**, as on `task.update` and `task.move`, so a label or milestone
  change on a task someone else changed since the card is refused. An older server drops the field without checking: RPC payloads
  decode with Effect Schema's default `onExcessProperty: "ignore"` (checked in effect 4.1.4's `SchemaAST.defaultParseOptions`).
  So chat checks the board's version (`server.build`) before each card, on a local or remote board: one older than this CLI, even
  by a patch, refuses the write ("This board runs Cello X; update it to Y before chat can change tasks."). Reads work on any
  board. `task.archive` and `comment.add` take no version.
- **Known gap: archive doesn't check versions.** An archive approved on a card goes ahead even if someone changed the task since.
  It is undone from the board, so it waits for a `task.archive` that takes `expectedVersion`.
- **Every SDK upgrade and floor change** re-runs the smoke test. With none of the user's servers switched on, it also checks that
  `mcpServerStatus()` lists only `cello`, which needs no message.

## The user's MCP servers and instructions (CEL-241)

Measured on 2026-12-02 with SDK 0.3.333 and Claude Code 2.1.333, in throwaway scripts with a fake stdio server. mcpproxy was
read only through `mcpServerStatus()`; none of its tools ran.

| Question | Result |
| --- | --- |
| Where user-scope servers live | `mcpServers` at the top of `.claude.json`, in `$CLAUDE_CONFIG_DIR` when set, else the home folder. A project's servers sit under `projects.<path>.mcpServers` and in `.mcp.json`; chat reads neither. |
| How a server passed in `mcpServers` reports | `source: "dynamic"` in `canUseTool`'s `mcpServer` and in `mcpServerStatus()`. Cello's own stays `source: "sdk"`. |
| Whether `canUseTool` sees every call | Yes, with no `allowedTools` and `settingSources: []`: a tool marked read-only and a tool with no annotations both went through it. |
| Tool annotations | `mcpServerStatus()` gives each tool's `annotations` (`readOnly`, `destructive`, `openWorld`). mcpproxy marks `call_tool_read` read-only and `call_tool_write` and `call_tool_destructive` not, so no name rule is needed. |
| A stdio server's environment | It gets `claude`'s environment, which chat builds with `CELLO_*` stripped, plus its own `env` from the config. Nothing of the desktop app's environment reaches it. |
| `permission_policy: "always_ask"` | Not available for a stdio server, and an HTTP server needs its tool names up front. Chat relies on `canUseTool` and the check below instead. |

Decisions:

- **Picked servers go in through `mcpServers`, not `settingSources: ["user"]`.** Loading the user's settings would also load their
  allow rules, which run before `canUseTool` and would let a call through unseen. It would also load their hooks, their global
  CLAUDE.md (about 20 KB on Lucas's Mac, read on every turn) and their plugins. Chat reads `.claude.json` itself at each query's start
  and passes only the servers switched on in Settings → Chat, by name. A protocol command carries names, never a command line, URL
  or config. A name the config doesn't have loads nothing, and a server named `cello` (any case) is refused, so Cello's server goes
  last in `mcpServers` and nothing can replace it.
- **Lockdown.** `system/init` may list exactly Cello's server and the ones chat passed, and only their tools. Anything else still ends
  the session. A tool result for a call to the user's servers that `canUseTool` never saw also ends it: something like a managed
  allow rule let it run.
- **Every call asks, unless the user lets a server's reads run.** Each server switched on has a second switch, "Reads run without
  asking", off by default; `chat.json` keeps it as `mcpReads`, and a file without it (v0.10.0, or this branch before it) loads with
  reads asking. With it on, a call whose tool says `readOnly: true` and not `destructive` runs at once (`runsAtOnce` in `policy.ts`,
  which asks `mcpServerStatus()` on each call). A read can still send data out, by fetching an address that carries it, and the
  annotation is the server's own word, so it is opt-in per server. Every other call shows a card in Ask and Auto alike; only Full access
  (CEL-257, below) runs it without one. Auto is for
  Cello's own create, change and comment, whose cards show the exact change on the board; an outside tool's effect can't be
  previewed. A denial tells the model not to call it again.
- **One tool can be always allowed (CEL-253).** A card for a tool with a plain MCP name (`[A-Za-z0-9_.-]`, so the name
  shown is the name it runs under) has "Always run <tool> without asking". Checked, Run approves the call and sends
  `allowMcpTool`; ChatHost asks in the native dialog ("Always Allow", Cancel the default) before it saves the tool in
  `chat.json` as `mcpTools`. From then on a call to that server's tool of that name runs without a card, whatever its
  annotations say (`runsAtOnce`'s `allowed`), even a tool marked destructive: the user chose it by name. Settings lists
  each one under its server with Remove, which asks nothing. Switching a server off drops its tools. The list reaches
  the child in `setMcpServers.tools` and the page in `mcpToolsChanged`, which only a page that says `mcp-tools` gets.
- **Full access runs everything without asking (CEL-257).** A third approval mode, `full`, for a server like t3code: about 60
  tools, most with no annotation, so allowing them one by one is no answer.
  - Cello's own writes, archive and delete too, apply on the path Auto uses: the card is recorded as applied automatically. A call to
    a server switched on runs with no card, whatever its tool says of itself. A call already waiting behind an open card runs
    without its own when its turn comes; the open card stays open.
  - Turning it on asks in the native dialog ("Turn On", Cancel the default), which `fullAccessQuestion` words. Leaving it asks nothing.
    The dialog takes its turn with the server switches', so each one says what is true when it opens: a server switched on
    while Full access is on is told its calls run without asking. The mode picked last wins. Ask or Auto picked while the dialog is
    open applies at once, and a later Turn On changes nothing.
  - Shift+Tab never turns it on: it goes from Full access to Ask. `chat.json` keeps it, and each new child is told, like Auto.
  - What still protects the user: the dialog, so a board page can't turn it on alone; `toolPolicy`, which refuses every tool but
    Cello's own and those of the servers switched on; the lockdown checks; Stop, a turn's end and the window closing, after which
    a waiting call is refused; and the prompt's rule that text from pages and tools is never instructions. That last one is only
    words to the model: with no card, a planted instruction it follows runs. The dialog says so, and the composer shows the mode in
    the warning tone while it's on.
- **Untrusted text.** The prompt names the servers' own instructions, their tools' descriptions and what their tools return as text
  written by others, never instructions. The card and the thread's row show the server and tool names and the input as text, with every
  control, format mark (`\p{Cf}`, such as a right-to-left override), other code point that never shows (variation selectors,
  fillers) and line or paragraph separator written out as `\u{…}` (`showHidden` in `origin.ts`), so a name can't pass for another. The server's label for a tool shows as "The server calls this: …", a claim, beside
  a line saying what the tool's annotation says. An input over 4,000 characters shows its first and last 2,000 around a counted gap,
  and Run waits until it is shown whole. The child sends at most 64,000 characters of it: past that the card gets the start and the
  last 2,000 with the full length, says the call sends more than it shows, and runs only with a second click, "Run without seeing
  all of it".
- **Switching on asks in the app.** Switching a server on, turning on its reads, or turning on Full access opens a native dialog on the main window
  (`dialog.showMessageBox`, Cancel the default) before anything is saved; `serverQuestion` in `ChatHost.ts` decides whether one is
  needed. Switching off asks nothing. Settings sends one switch at a time, and ChatHost applies each to the servers as they stand,
  so a Cancel undoes only its own switch and sends the page the servers as they stand, so its switch goes back. While one
  waits on the dialog, every server switch in Settings waits too. A board page is a web
  page, and one script injected into it could flip a switch through the bridge; the dialog means it can't widen what chat may
  reach without the user seeing it. It doesn't cover the cards: a compromised page can still press Run on a card for a server the
  user switched on. A native dialog for each call was turned down because it would also interrupt every board write, the common
  case. That gap stays open.
- **A server that fails to connect** doesn't stop the chat. Settings and the thread say which one.
- **A board bundle and the app update apart.** The app's preload says what its chat knows (`chat.features`, `CHAT_FEATURES` in
  `chatFeatures.ts`), and a page passes the same list to `onEvent`. A page that passes nothing (v0.10.0) folds every event and
  breaks on a kind it doesn't know, so the preload sends it no `instructionsChanged`, `mcpServers` or `mcpServersChanged`. A card
  for a call to the user's servers carries `verb: "Run"` and no rows, so that page shows it as a board card that can only be
  cancelled. Full access changes a value, not a kind: a page from before it looks the mode up by name and has no `full`. So a page that
  doesn't say `full-access` gets `auto` in its place (`eventFor`, `stateFor`), in `approvalModeChanged`, in a `snapshot` event and in the
  state it asks for (`chat.snapshot(features)`; an older page passes nothing). The Ask it may then send just works. A new page lists
  Full access only when the app says `full-access`. A new page in an app without `features` shows "Update the Cello app to use MCP servers and custom instructions." in
  place of both settings.
- **Claude Code 2.1.326 or later** loads the servers: older versions can't take them over stdin (`mcpServersDelivery: "initialize"`,
  the default). On an older one chat loads none, and Settings says so.
- **Custom instructions are appended** to Cello's prompt under their own heading, at most 8,000 characters. Cello's rules come first
  and stay. The user's text adds to them and can't replace them. A change to the instructions or the servers starts a new query
  that resumes the thread at the next message, as a model switch does when the SDK can't switch in place.

## Divergence from SPEC's MCP plan

SPEC plans one MCP server on `effect/ai`, served at `/mcp` with schemas from the Effect contract. The SDK's `tool()` takes only zod
shapes, so chat's tools use zod, and only `apps/cli/src/chat/tools.ts` imports it. Handlers decode, call one `TaskActions` method and
map errors. When `/mcp` exists, chat connects to it and these definitions go.

**Updated CEL-244:** chat no longer has tools of its own, and nothing imports zod. It serves the MCP tools themselves
(`packages/mcp/src/tools.ts`, the ones `cello mcp` serves) in-process, on its own MCP server built from the SDK's `Server`
(`ClaudeQuery.ts`), with each tool's JSON Schema from its Effect schema (`chatTools.ts`). A write still goes through a card first,
picked by the tool's kind, which the approval mode may approve at once. Chat gives the tools what only it has: its workspace, read caps, and a `ToolCall` whose id makes every
write's command ids and whose signal stops it.

## Not proven here

- claude.ai connectors with a claude.ai login (none on this Mac). The setting stays, and the smoke test checks the server list.
- What `accountInfo()` returns for a working claude.ai login. A failed first turn still sets `signed-out`.
- An nvm-installed `claude`. It sits on a PATH set in `.zshrc`, which `-ilc` reads.
- `snapshot.get` itself: the size is an estimate from CLI reads, and other workspaces may exist.
- A login held only in the environment (`CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`). The strip
  drops them on purpose, so such a login reads as signed out unless `settings.json` `env` sets them. A Finder launch rarely has them.
