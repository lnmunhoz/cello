// Cello chat's agent (CEL-153): drives the user's own `claude` through the Agent SDK for the desktop app's chat
// panel, and reports what happens as ChatEvents. One live query at a time, fed by streaming input; a thread is
// one SDK session in this board's own folder (threads.ts). The board's state follows the event stream, so each
// message carries a current `<board_context>`. The tools are the MCP tools `cello mcp` serves (chatTools.ts). Reads
// run; each write waits for Lucas to approve its card, unless the approval mode is `auto` and the call isn't
// destructive, or it is `full` (policy.ts). The model and effort picked in the panel
// apply from the next message: the live query switches before it gets it, or, if it can't, a new one resumes the thread.
// The MCP servers switched on in Settings and the user's own instructions (CEL-241) are fixed per query: a change
// to either starts a new query that resumes the thread at the next message. A call to one of those servers runs at
// once when the user lets it (a read, a tool always allowed, Full access), and shows a card otherwise (policy.ts).
//
// Every SDK call can fail (a deleted transcript, a claude that exits): each becomes an `error` event with a short
// sentence of ours, never claude's own error text, which can carry its stderr and an apiKeyHelper's output.
import { messageOf } from "@cello/domain/error"
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import type { BatchResult } from "@cello/client/batch"
import { CelloClient } from "@cello/client/client"
import type { BoardState } from "@cello/client/sync/applyEvents"
import { follow, sourceFromClient } from "@cello/client/sync/follow"
import {
  type ApprovalMode,
  type ChatCommand,
  type ChatEffort,
  type ChatEvent,
  type ChatModel,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  EXTERNAL_DENIED,
  MCP_FLOOR,
  type McpServerInfo,
  type AllowedTool,
  isAllowed,
  toolsOf,
  type WriteRef,
} from "@cello/domain/chat"
import { CHAT_SOURCE, showHidden } from "@cello/domain/origin"
import { atLeast, CLAUDE_FLOOR, type ClaudeProbe, type SignIn } from "@cello/host/claudeCode"
import type { CliFailure } from "@cello/client/output/errors"
import { LocalFiles, McpBoard, type ReadCaps } from "@cello/mcp/McpBoard"
import { inputProblem } from "@cello/mcp/server"
import type { CelloTool, ToolNeeds } from "@cello/mcp/tools"
import type { Flavor } from "@cello/release/flavor"
import { olderBoardText } from "@cello/release/updates"
import { cut } from "@cello/text/cut"
import * as Context from "effect/Context"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { limitsFor, type TaskActions } from "@cello/client/TaskActions"
import * as Result from "effect/Result"
import { boardContext, type ChatScope } from "./boardContext.ts"
import { type CanUseTool, type ChatQuery, ClaudeQuery, type Options, type QueryOptions, type SDKMessage, type SDKUserMessage } from "./ClaudeQuery.ts"
import { claudeEnv } from "./env.ts"
import { chosenServers, type FoundServer, type ServerConfig, serverList } from "./mcpServers.ts"
import { chatTools } from "./chatTools.ts"
import { appliesAtOnce, approvalBook, CANCELLED, cardQueue, CLOSED, runsAtOnce, toolPolicy } from "./policy.ts"
import { type Preview, previewOf } from "./preview.ts"
import { systemPrompt } from "./prompt.ts"
import { loadFiles, messageContent } from "./attachments.ts"
import { readLocalFile } from "../mcp.ts"
import { chatFolder, itemsOf, seedText, threadsOf, threadTitle } from "./threads.ts"
import { cardInput, type ChatTool, externalError, externalSummary, splitToolName, startSummary, stringField, toolErrorText, ToolProblem } from "./tools.ts"

type Env = Readonly<Record<string, string | undefined>>
type Found = Extract<ClaudeProbe, { kind: "found" }>

/**
 * Claude Code's own tools (2.1.333's names), refused by name as well as by `tools: []`, in case a later claude
 * adds one back. The `system/init` check (lockdownBreach) catches any this list misses.
 */
const BUILT_IN = [
  "Agent", "Task", "Bash", "BashOutput", "KillShell", "Read", "Edit", "MultiEdit", "Write", "Glob", "Grep", "LSP", "NotebookEdit",
  "NotebookRead", "WebFetch", "WebSearch", "TodoWrite", "Skill", "SlashCommand", "ToolSearch", "ListMcpResourcesTool",
  "ReadMcpResourceTool", "ReadMcpResourceDirTool", "RefreshMcpTools", "AskUserQuestion", "EnterPlanMode", "ExitPlanMode",
  "TaskCreate", "TaskGet", "TaskUpdate", "TaskList", "TaskOutput", "TaskStop", "Monitor", "Workflow", "SendMessage", "TeamCreate",
  "TeamDelete", "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "RemoteTrigger", "EnterWorktree", "ExitWorktree",
  "PushNotification", "ReadNotifications", "Sleep", "Artifact", "Projects", "ClaudeDesign", "SendFeedback", "ReportFindings",
  "ProposeGoal", "OfferChromeSetup",
]

/**
 * Every option that keeps chat's `claude` to Cello's tools and the user's servers switched on: nothing else from
 * the user's setup but the sign-in.
 */
export const queryOptions = (input: {
  readonly claude: Pick<Found, "path" | "PATH">
  readonly cwd: string
  readonly env: Env
  readonly version: string
  readonly signIn: SignIn
  readonly tools: ReadonlyArray<ChatTool>
  readonly canUseTool: CanUseTool
  readonly model: ChatModel
  readonly effort: ChatEffort
  /** The user's servers to load, by name (mcpServers.ts). */
  readonly servers: Readonly<Record<string, ServerConfig>>
  readonly instructions: string
}): QueryOptions => ({
  // Claude Code's aliases: each follows its current model of that kind.
  model: input.model,
  effort: input.effort,
  pathToClaudeCodeExecutable: input.claude.path,
  tools: [],
  disallowedTools: BUILT_IN,
  strictMcpConfig: true,
  settingSources: [],
  // No skills of any kind: listed ones only, and none listed.
  skills: [],
  // The SDK passes `settings` on claude's command line, where `ps` shows it: the sign-in's tokens go in `env`.
  // The rest switch off what reaches a session without settingSources: hooks, claude.ai's synced plugins and
  // skills and its connectors, and Claude Code's bundled skills.
  settings: {
    ...(input.signIn.apiKeyHelper === undefined ? {} : { apiKeyHelper: input.signIn.apiKeyHelper }),
    disableClaudeAiConnectors: true,
    disableAllHooks: true,
    syncClaudeAiPlugins: false,
    syncClaudeAiSkills: false,
    disableBundledSkills: true,
  },
  celloTools: input.tools,
  userServers: input.servers,
  permissionMode: "default",
  // No allowedTools: an entry there runs the tool before canUseTool can check which server it came from.
  canUseTool: input.canUseTool,
  // An `@path` in a task title never attaches a file, and `/x` never runs a command.
  verbatimPrompts: true,
  extraArgs: { "disable-slash-commands": null },
  includePartialMessages: true,
  systemPrompt: systemPrompt(Object.keys(input.servers), input.instructions),
  cwd: input.cwd,
  // Counts per user message in streaming input; a trip ends that turn only.
  maxTurns: 15,
  env: claudeEnv(input.env, { PATH: input.claude.PATH, version: input.version, signIn: input.signIn.env }),
})

/**
 * What a session loaded beyond Cello's tools and the user's servers it was given (`servers`), from its `system/init`
 * message; null when nothing. The lockdown rests on `tools: []` and `settingSources: []`: a claude that ignores them
 * must not get a turn. Part of Claude Code itself passes, as it loads whatever the options: its built-in agents (only
 * a tool, refused here, can start one) and its built-in plugins (path `builtin`; their hooks are off and their tools,
 * skills and servers would show).
 */
export const lockdownBreach = (init: {
  readonly tools: ReadonlyArray<string>
  readonly mcp_servers?: ReadonlyArray<{ readonly name: string }>
  readonly skills?: ReadonlyArray<string>
  readonly plugins?: ReadonlyArray<{ readonly name: string; readonly path?: string }>
}, servers: ReadonlyArray<string> = []): string | null => {
  const allowed = ["cello", ...servers]
  const extra = [
    ...init.tools.filter((t) => !allowed.some((name) => t.startsWith(`mcp__${name}__`))),
    ...(init.mcp_servers ?? []).filter((s) => !allowed.includes(s.name)).map((s) => `server ${s.name}`),
    ...(init.skills ?? []).map((s) => `skill ${s}`),
    ...(init.plugins ?? []).filter((p) => p.path !== "builtin").map((p) => `plugin ${p.name}`),
  ]
  return extra.length === 0 ? null : extra.slice(0, 5).join(", ") + (extra.length > 5 ? `, and ${extra.length - 5} more` : "")
}

/** A short reason for a claude that failed, never its error text: "exited with code 1", else "stopped". */
export const shortReason = (error: unknown): string => {
  const code = /exited with code (\d+)/.exec(messageOf(error))?.[1]
  return code === undefined ? "stopped unexpectedly" : `exited with code ${code}`
}

/** An SDK failure for the log: its kind and exit code only, since its text can carry an apiKeyHelper's output. */
export const causeLine = (error: unknown): string => `(${error instanceof Error ? error.name : typeof error}: ${shortReason(error)})`

export interface ChatConfig {
  /** Where chat keeps each board's folder (CELLO_CHAT_DIR: the desktop app's `<userData>/chat`). */
  readonly chatDir: string
  /** The board's address: it names the board's folder. */
  readonly boardUrl: string
  readonly env: Env
  readonly version: string
  readonly flavor: Flavor
  readonly emit: (event: ChatEvent) => void
  readonly findClaude: () => Promise<ClaudeProbe>
  readonly signIn: () => SignIn
  /** The MCP servers in the user's Claude Code config (mcpServers.ts `serverReader`), read at each message. */
  readonly readMcpServers: () => Promise<ReadonlyArray<FoundServer>>
  readonly now: () => number
  readonly timeZone: string
  /** A failure in the CLI's words, as `cello mcp` answers it. */
  readonly explain: (error: unknown) => string
  /** Sends a file's bytes to the board (POST /uploads) and answers the upload's id: a comment's files. */
  readonly upload: (name: string, bytes: Uint8Array) => Effect.Effect<string, CliFailure>
}

class BoardUnreachable extends Data.TaggedError("BoardUnreachable") {}

/** An SDK call that failed; `message` is the panel's sentence, `cause` goes to the log only. */
class SdkFailed extends Data.TaggedError("SdkFailed")<{ readonly message: string; readonly cause: unknown }> {}

/** Streaming input: messages pushed in, read by the SDK as they come; `end` finishes it. */
const inbox = () => {
  const pending: SDKUserMessage[] = []
  let wake: (() => void) | null = null
  let ended = false
  const ping = () => {
    wake?.()
    wake = null
  }
  async function* messages(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      const next = pending.shift()
      if (next) yield next
      else if (ended) return
      else {
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
    }
  }
  return {
    messages: messages(),
    push: (content: SDKUserMessage["message"]["content"]) => {
      pending.push({ type: "user", message: { role: "user", content }, parent_tool_use_id: null })
      ping()
    },
    end: () => {
      ended = true
      ping()
    },
  }
}

interface Live {
  readonly query: ChatQuery
  readonly input: ReturnType<typeof inbox>
  closed: boolean
  /** What its next message runs on. */
  model: ChatModel
  effort: ChatEffort
  /** The user's servers it loaded. */
  readonly servers: ReadonlyArray<string>
  /** Every server in the config when it started, for Settings' list once claude says how each connected. */
  readonly found: ReadonlyArray<FoundServer>
  /** What it started with (fixedOf): a change to any of it needs a new query. */
  readonly fixed: string
  /** Calls to the user's servers canUseTool saw: one that ran without it ends the session. */
  readonly asked: Set<string>
}

/** Ends a query and its `claude`; its messages are ignored from here on. */
const closeHandle = (handle: Live) => {
  handle.closed = true
  handle.input.end()
  try {
    handle.query.close()
  } catch {
    // Already gone.
  }
}

/** The running turn: its streamed message, whether Stop was asked, and what failed. Stop and closing abort `aborts`. */
interface Turn {
  readonly aborts: AbortController
  messageId: string
  stopping: boolean
  error: string | null
  resetsAt: number | null
}

/**
 * What a read answers in chat: claude here has no Read tool, and Claude Code saves an answer too big for the turn to
 * a file only Read opens, so a read past these is cut and says so (as chat's own tools did before CEL-244).
 */
const CHAT_READ_CAPS: ReadCaps = { tasks: 25, description: 8192, comment: 1024, doc: 12_288 }

const STATUS_TEXT = {
  "not-found": "Claude Code isn't installed, or Cello can't find it. Install it, run claude in a terminal and sign in, then Retry.",
  "signed-out": "Claude Code isn't signed in. Run claude in a terminal and sign in, then Retry.",
}

const otherError = (message: string): ChatEvent => ({ kind: "error", error: "other", message, resetsAt: null })

/**
 * What a query is fixed to, to tell when it changed: the instructions, each server's config as loaded (a fixed URL,
 * a new token, `claude mcp add`) and whether claude could take them (`claude update`). A hash, so the configs'
 * secrets sit in no field of ours.
 */
const fixedOf = (instructions: string, servers: Readonly<Record<string, ServerConfig>>, canLoad: boolean) =>
  createHash("sha256").update(JSON.stringify([instructions, Object.entries(servers).sort(([a], [b]) => a.localeCompare(b)), canLoad])).digest("hex")

/** Claude Code's word for a server's state, as Settings shows it. */
const serverStatus = (status: string): McpServerInfo["status"] =>
  status === "connected" || status === "pending" || status === "needs-auth" ? status : "failed"

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => stringField(b, "text") ?? "").join("") : ""

export class ChatAgent extends Context.Service<ChatAgent, {
  readonly status: () => Effect.Effect<void>
  readonly send: (command: Extract<ChatCommand, { kind: "send" }>) => Effect.Effect<void>
  readonly stop: () => Effect.Effect<void>
  readonly decide: (command: Extract<ChatCommand, { kind: "decide" }>) => Effect.Effect<void>
  readonly setApprovalMode: (mode: ApprovalMode) => Effect.Effect<void>
  readonly setModel: (model: ChatModel, effort: ChatEffort) => Effect.Effect<void>
  readonly setInstructions: (text: string) => Effect.Effect<void>
  readonly setMcpServers: (names: ReadonlyArray<string>, reads: ReadonlyArray<string>, tools?: ReadonlyArray<AllowedTool>) => Effect.Effect<void>
  readonly refreshMcpServers: () => Effect.Effect<void>
  readonly newChat: (seed: string | undefined) => Effect.Effect<void>
  readonly listThreads: () => Effect.Effect<void>
  readonly openThread: (sessionId: string) => Effect.Effect<void>
  readonly renameThread: (sessionId: string, title: string) => Effect.Effect<void>
  readonly deleteThread: (sessionId: string) => Effect.Effect<void>
}>()("cello/ChatAgent") {
  static readonly layer = (config: ChatConfig): Layer.Layer<ChatAgent, never, ClaudeQuery | CelloClient | TaskActions> =>
    Layer.effect(ChatAgent, Effect.gen(function* () {
      const sdk = yield* ClaudeQuery
      const client = yield* CelloClient
      const services = yield* Effect.context<CelloClient | TaskActions>()
      const scope = yield* Effect.scope
      const cwd = chatFolder(config.chatDir, config.boardUrl)
      /** Where the desktop app saves the files attached to messages (CEL-245). */
      const filesDir = path.join(config.chatDir, "files")
      // claude won't start in a folder that isn't there; the SDK reports that as a binary that can't launch.
      fs.mkdirSync(cwd, { recursive: true })
      const { emit } = config

      let claude: Found | null = null
      let ready = false
      /** The open thread. A new one has no transcript until its first message. */
      let sessionId: string = crypto.randomUUID()
      /** Whether this thread's `threadOpened` has been emitted (false only for the initial thread before its first send). */
      let announced = false
      /** Its transcript exists: the next query resumes it. */
      let started = false
      /** The thread list has been sent since this thread's first turn. */
      let listed = false
      let mode: "live" | "read-only" | "expired" = "live"
      /** Read as each call would run or show its card: a switch reaches the calls waiting, never a card already open. */
      let approvalMode: ApprovalMode = "ask"
      const fullAccess = () => approvalMode === "full"
      /** Read as each message is sent: a switch never changes a reply already running. */
      let model: ChatModel = DEFAULT_MODEL
      let effort: ChatEffort = DEFAULT_EFFORT
      /** Added after Cello's prompt; read as each query starts. */
      let instructions = ""
      /** The user's servers switched on, by name; read as each query starts. */
      let serverNames: ReadonlyArray<string> = []
      /** The servers whose reads run without asking: read at each call, so a change needs no new query. */
      let serverReads: ReadonlyArray<string> = []
      /** The tools that run without a card, whatever they say of themselves (CEL-253): read at each call too. */
      let serverTools: ReadonlyArray<AllowedTool> = []
      /** What the last query's claude said of each server switched on. */
      const serverStatuses = new Map<string, McpServerInfo["status"]>()
      /** A title given before the thread's first message: it starts with it. */
      let pendingTitle: string | null = null
      /** An old thread's summary, sent with each message until one turn succeeds. */
      let seed: string | null = null
      let live: Live | null = null
      let turn: Turn | null = null
      let chatScope: ChatScope = { workspaceId: "", projectKey: null, taskKey: null }
      let board: { readonly workspaceId: string; state: BoardState; connection: "live" | "reconnecting" } | null = null
      let boardFiber: Fiber.Fiber<void, unknown> | null = null
      /** Each tool row's line: its start, then what the handler found, and a write's items; `server`: one of the user's. */
      const results = new Map<string, { readonly summary: string; readonly write?: BatchResult; readonly server?: string; readonly ref?: WriteRef }>()
      /** Tool calls whose row already has its result: a write that finishes later (after Stop) reports again. */
      const resultSent = new Set<string>()
      const toolFinished = (toolUseId: string, ok: boolean, summary: string, write: BatchResult | undefined, ref?: WriteRef) =>
        emit({ kind: "toolFinished", toolUseId, ok: write?.ok ?? ok, summary, commandIds: write?.commandIds ?? [], committed: write?.committed ?? [], items: write?.items ?? null, ...(ref ? { ref } : {}) })

      const book = approvalBook()
      const cards = cardQueue(emit)
      /** The board as the tools see it at a call: the panel's project is the one a call without `project` is about. */
      const mcpBoard = () =>
        McpBoard.of({
          httpUrl: config.boardUrl,
          flavor: config.flavor,
          project: chatScope.projectKey === null ? null : { key: chatScope.projectKey },
          ...(chatScope.workspaceId === "" ? {} : { workspaceId: chatScope.workspaceId }),
          readCaps: CHAT_READ_CAPS,
          version: config.version,
          source: CHAT_SOURCE,
          explain: config.explain,
          upload: config.upload,
        })
      const tools: ReadonlyArray<ChatTool> = chatTools({
        // A file by path is one of the chat's attached files (CEL-245): the tools read only from that folder.
        run: <A>(effect: Effect.Effect<A, never, ToolNeeds>) =>
          Effect.runPromiseWith(services)(effect.pipe(Effect.provideService(McpBoard, mcpBoard()), Effect.provideService(LocalFiles, { read: readLocalFile(filesDir) }))),
        claim: book.claim,
        finished: (id, summary, write) => {
          if (id !== null && !resultSent.has(id)) results.set(id, { summary, ...(write?.batch ? { write: write.batch } : {}), ...(write?.ref ? { ref: write.ref } : {}) })
          // A write that ends after its row was closed (Stop) says what it did after all.
          else if (id !== null && write) toolFinished(id, write.ok, summary, write.batch, write.ref)
          // Only a write lets the next card read the board after it: a read can end while an earlier write still runs.
          if (write) cards.written()
        },
      })

      /**
       * A write's card, read from the board when the call reaches the front of the queue (so it shows what the writes
       * before it did). A board older than this CLI would drop the versions the writes pass, so it gets no card.
       */
      const cardOf = (tool: CelloTool, input: unknown, signal: AbortSignal) =>
        Effect.gen(function* () {
          const state = board?.state
          if (state === undefined) return yield* new ToolProblem({ message: "Can't reach the Cello board." })
          const { version } = yield* client["server.build"]({})
          const older = olderBoardText(version, config.version, "chat can change tasks")
          if (older !== null) return yield* new ToolProblem({ message: older })
          return yield* previewOf(tool, input, { board: state, scope: chatScope, source: CHAT_SOURCE, limits: limitsFor(signal) })
        })

      /**
       * Asks for a write with a card. Approved, the input with only the checked rows is recorded for its handler under
       * this call's command ids, with the turn's signal; a name problem refuses the call with no card. In `auto` mode, or
       * `full` (as it is when the card reaches the front), the card approves itself with every row, on the same path, so the
       * handler's checks and the queue's order hold.
       */
      const approve = async (tool: CelloTool, raw: unknown, toolUseId: string, sdkSignal: AbortSignal) => {
        const parsed = Effect.runSync(Effect.result(tool.decode(raw ?? {})))
        if (Result.isFailure(parsed)) return { behavior: "deny" as const, message: inputProblem(tool, parsed.failure) }
        const turnSignal = turn?.aborts.signal
        // A call after its turn ended has no card to wait on.
        if (turnSignal === undefined) return { behavior: "deny" as const, message: CLOSED }
        const signal = AbortSignal.any([sdkSignal, turnSignal])
        let preview: Preview | null = null
        const answer = await cards.ask(async () => {
          const read = await Effect.runPromiseWith(services)(Effect.exit(cardOf(tool, raw, signal)))
          if (Exit.isFailure(read)) return { deny: toolErrorText(Cause.squash(read.cause)) }
          preview = read.value
          const { title, verb, rows, plain } = read.value
          return { card: { toolUseId, title, verb, rows, ...(plain ? { plain } : {}) } }
        }, signal, () => appliesAtOnce(approvalMode, tool.kind))
        if (answer.outcome === "refused") return { behavior: "deny" as const, message: answer.message }
        if (answer.outcome !== "approved" || preview === null) return { behavior: "deny" as const, message: answer.outcome === "cancelled" ? CANCELLED : CLOSED }
        const { rows, keep } = preview as Preview
        const input = keep(answer.kept)
        const unchecked = rows.filter((r) => !answer.kept.includes(r.index)).map((r) => r.key ?? r.title)
        book.record(toolUseId, { tool: tool.name, input, baseId: `chat:${sessionId}:${toolUseId}`, unchecked, signal: turnSignal })
        return { behavior: "allow" as const, updatedInput: input }
      }

      /**
       * A call to one of the user's servers: it runs when the user always allows that tool (CEL-253), or let that
       * server's reads run without asking and its tool says, now, that it only reads (asked each call, so a server that
       * reconnected with other tools is read again), or in Full access (CEL-257); anything else waits for a card, and
       * runs without one if Full access is on by its turn.
       */
      const external = async (handle: Live, server: string, tool: string, input: Parameters<CanUseTool>[1], options: Parameters<CanUseTool>[2]) => {
        handle.asked.add(options.toolUseID)
        const turnSignal = turn?.aborts.signal
        const status = await handle.query.mcpServerStatus().catch(() => [])
        // Closed or its turn over while it was read (a thread switch, the lockdown, Stop, a result): its card would
        // land on whatever comes next.
        if (handle.closed || turnSignal === undefined || turnSignal.aborted) return { behavior: "deny" as const, message: CLOSED }
        const annotations = status.find((s) => s.name === server && s.source !== "sdk")?.tools?.find((t) => t.name === tool)?.annotations
        if (fullAccess() || runsAtOnce(annotations, serverReads.includes(server), isAllowed(serverTools, server, tool))) return { behavior: "allow" as const, updatedInput: input }
        // All of it is the server's or the model's text: what doesn't show is written out, so the card reads as it runs.
        const label = options.title ?? options.displayName
        const shownTool = showHidden(tool)
        const answer = await cards.askExternal({
          toolUseId: options.toolUseID,
          title: `${server} · ${shownTool}`,
          server,
          tool: shownTool,
          label: label === undefined ? null : cut(showHidden(label), 200),
          annotation: annotations?.destructive === true ? "destructive" : annotations?.readOnly === true ? "read-only" : "none",
          ...cardInput(input),
        }, AbortSignal.any([options.signal, turnSignal]), fullAccess)
        if (answer.outcome === "approved") return { behavior: "allow" as const, updatedInput: input }
        return { behavior: "deny" as const, message: answer.outcome === "cancelled" ? EXTERNAL_DENIED : CLOSED }
      }

      /** canUseTool for one query: `own` is that query, whatever is live when a call comes. */
      const canUseToolOf = (own: () => Live | null): CanUseTool => async (toolName, input, options) => {
        const handle = own()
        const decision = toolPolicy(toolName, options.mcpServer, handle?.servers ?? [])
        if (decision.behavior === "external") return external(handle!, decision.server, decision.tool, input, options)
        return decision.behavior === "card" ? approve(decision.tool, input, options.toolUseID, options.signal) : decision
      }

      /** Settings' list of the user's servers in `found`, the config as it was read. */
      const emitServers = (found: ReadonlyArray<FoundServer>) => {
        const outdated = claude !== null && !atLeast(claude.version, MCP_FLOOR)
        emit({ kind: "mcpServers", servers: serverList(found, serverNames, serverStatuses, outdated) })
      }

      /**
       * What a query on `found` loads now, from the config as it is: older claudes can't take servers over stdin and
       * would fail to start, so they get none (Settings says so).
       */
      const planFor = (found: Found) =>
        Effect.map(Effect.promise(config.readMcpServers), (all) => {
          const canLoad = atLeast(found.version, MCP_FLOOR)
          const servers = canLoad ? chosenServers(all, serverNames) : {}
          return { all, servers, fixed: fixedOf(instructions, servers, canLoad) }
        })

      /**
       * A query's options on the picked model and effort, or on `on` (the sign-in check runs on the defaults), with
       * `servers` loaded: the sign-in check loads none, and a claude too old to take them over stdin gets none.
       */
      const optionsFor = (
        found: Found,
        extra: Partial<Options>,
        on: { readonly model: ChatModel; readonly effort: ChatEffort } = { model, effort },
        servers: Readonly<Record<string, ServerConfig>> = {},
        own: () => Live | null = () => null,
      ): QueryOptions => ({
        ...queryOptions({ claude: found, cwd, env: config.env, version: config.version, signIn: config.signIn(), tools, canUseTool: canUseToolOf(own), ...on, servers, instructions }),
        ...extra,
      })

      /** One SDK call; a failure is SdkFailed with `message`, and its cause goes to the log (stderr). */
      const sdkCall = <A>(call: () => Promise<A> | A, message: string) =>
        Effect.tryPromise({ try: async () => call(), catch: (cause) => new SdkFailed({ message, cause }) }).pipe(
          Effect.tapError((e) => Effect.logWarning(`${message} ${causeLine(e.cause)}`)),
        )

      /** A session the SDK says isn't there: deleting or renaming it is then already done. */
      const gone = (e: SdkFailed) => /not found/i.test(messageOf(e.cause))
      const unlessGone = <R>(effect: Effect.Effect<void, SdkFailed, R>) => Effect.catchIf(effect, gone, () => Effect.void)

      /** A failed SDK call ends the command with its sentence on the panel. */
      const reported = <R>(effect: Effect.Effect<void, SdkFailed, R>) =>
        Effect.catchTag(effect, "SdkFailed", (e) => Effect.sync(() => emit(otherError(e.message))))

      const emitThreads = sdkCall(() => sdk.listSessions(cwd), "Can't read the chat list.").pipe(
        Effect.map((sessions) => emit({ kind: "threads", threads: threadsOf(sessions) })),
      )

      /** Runs `effect` beside the current command, with this layer's services (and serve's stderr logger). */
      const fork = (effect: Effect.Effect<void, SdkFailed, CelloClient | TaskActions>) => Effect.runForkWith(services)(reported(effect))

      const statusOf = () => claude && { path: claude.path, version: claude.version }

      /** The turn's calls with no result yet: a write that finishes later reports its row then. */
      const awaitLate = () => {
        for (const id of results.keys()) resultSent.add(id)
        results.clear()
      }

      /** The turn is over: its signal aborts, so every card it asked for closes (refused as closed) and none opens later. */
      const finish = (t: Turn) => {
        t.aborts.abort()
        cards.closeAll()
      }

      const endTurn = (handle: Live, subtype: string) => {
        const t = turn
        turn = null
        if (t === null) return
        finish(t)
        awaitLate()
        if (!listed) {
          listed = true
          fork(emitThreads)
        }
        if (t.error === "authentication_failed") {
          // The result says "success" even then: the assistant message is what tells. A fresh claude reads the
          // new sign-in, so Retry after signing in works.
          ready = false
          if (live === handle) live = null
          closeHandle(handle)
          emit({ kind: "status", status: "signed-out", detail: STATUS_TEXT["signed-out"], claude: statusOf() })
          return emit({ kind: "turnEnded", reason: "error" })
        }
        if (t.stopping) return emit({ kind: "turnEnded", reason: "stopped" })
        if (t.error !== null) {
          const at = t.resetsAt === null ? "" : ` It resets at ${new Date(t.resetsAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: config.timeZone })}.`
          emit(
            t.error === "rate_limit"
              ? { kind: "error", error: "rate-limit", message: `Claude's usage limit is reached.${at}`, resetsAt: t.resetsAt }
              : t.error === "overloaded"
              ? { kind: "error", error: "overloaded", message: "Claude is overloaded. Try again in a moment.", resetsAt: null }
              : otherError(`Claude Code stopped the reply: ${t.error}.`),
          )
          return emit({ kind: "turnEnded", reason: "error" })
        }
        if (subtype === "success") {
          seed = null
          return emit({ kind: "turnEnded", reason: "done" })
        }
        if (subtype === "error_max_turns") {
          emit(otherError("Claude used all its steps for this message. Ask again to go on."))
          return emit({ kind: "turnEnded", reason: "max-turns" })
        }
        emit(otherError("Claude Code stopped the reply with an error. Try again."))
        emit({ kind: "turnEnded", reason: "error" })
      }

      /** A session that loaded more than Cello's tools gets no turn: its claude is closed before it answers. */
      const refuse = (handle: Live, breach: string, why = `Chat stopped: Claude Code loaded more than Cello's tools (${breach}). A managed setting or plugin may add them.`) => {
        if (live === handle) live = null
        closeHandle(handle)
        ready = false
        cards.closeAll()
        emit(otherError(why))
        if (turn !== null) {
          finish(turn)
          turn = null
          emit({ kind: "turnEnded", reason: "error" })
        }
      }

      const onMessage = (handle: Live, m: SDKMessage) => {
        switch (m.type) {
          case "system": {
            if (m.subtype !== "init") return
            const breach = lockdownBreach(m, handle.servers)
            if (breach !== null) return refuse(handle, breach)
            if (handle.servers.length === 0) return
            // A server that didn't connect doesn't stop the chat: Settings and the thread say which.
            for (const s of m.mcp_servers) if (handle.servers.includes(s.name)) serverStatuses.set(s.name, serverStatus(s.status))
            emitServers(handle.found)
            return
          }
          case "stream_event": {
            if (m.parent_tool_use_id !== null || turn === null) return
            const e = m.event
            if (e.type === "message_start") turn.messageId = e.message.id
            else if (e.type === "content_block_delta" && e.delta.type === "text_delta") emit({ kind: "delta", messageId: turn.messageId, text: e.delta.text })
            return
          }
          case "assistant": {
            if (m.parent_tool_use_id !== null) return
            started = true
            for (const block of m.message.content) {
              if (block.type !== "tool_use") continue
              const { server, tool } = splitToolName(block.name, handle.servers)
              const summary = server === null ? startSummary(tool, block.input) : externalSummary(block.input)
              if (!results.has(block.id)) results.set(block.id, { summary, ...(server === null ? {} : { server }) })
              // A server's tool name is its own text: what doesn't show is written out, as on its card.
              emit({ kind: "toolStarted", toolUseId: block.id, tool: server === null ? tool : showHidden(tool), summary, ...(server === null ? {} : { server }) })
            }
            // A later message without one (claude retried) clears it.
            if (turn !== null) turn.error = m.error ?? null
            return
          }
          case "user": {
            const { content } = m.message
            if (!Array.isArray(content)) return
            for (const block of content) {
              if (block.type !== "tool_result") continue
              const ok = block.is_error !== true
              const found = results.get(block.tool_use_id)
              // Every call to the user's servers reaches canUseTool (no allowedTools, no settings): one that ran
              // without it means an allow rule chat can't see (managed settings), so the session ends. Claude Code
              // fills in an error for a call it never asked about (Stop, a tool gone, a deny rule): that one didn't run.
              if (found?.server !== undefined && ok && turn?.stopping !== true && !handle.asked.has(block.tool_use_id)) {
                return refuse(handle, "", "Chat stopped: Claude Code ran a tool of an MCP server without asking Cello first. A managed setting may allow it.")
              }
              results.delete(block.tool_use_id)
              resultSent.add(block.tool_use_id)
              // A write's own line beats its result text, which is the items' JSON.
              // An error from one of the user's servers is its text, cut to a line.
              const failed = ok ? undefined : found?.server === undefined ? textOf(block.content) : externalError(textOf(block.content))
              const summary = (found?.write ? found.summary : undefined) || failed || found?.summary || ""
              toolFinished(block.tool_use_id, ok, summary, found?.write, found?.ref)
            }
            return
          }
          case "rate_limit_event": {
            const resetsAt = m.rate_limit_info.resetsAt
            // Seconds since the epoch.
            if (turn !== null && resetsAt !== undefined) turn.resetsAt = resetsAt < 1e12 ? resetsAt * 1000 : resetsAt
            return
          }
          case "result":
            // A "success" can still be an error (is_error): it ends the turn as one, and keeps the seed.
            return endTurn(handle, m.subtype === "success" && m.is_error ? "error_during_execution" : m.subtype)
          // The rest (sign-in status, progress, suggestions, resets) change nothing on the panel.
          default:
            return
        }
      }

      /** Reads a query's messages until it ends; a query that dies mid-turn ends the turn with an error. */
      const pump = (handle: Live) =>
        Effect.promise(async () => {
          try {
            for await (const m of handle.query) if (!handle.closed) onMessage(handle, m)
            return null
          } catch (error) {
            return error ?? new Error("stopped")
          }
        }).pipe(Effect.flatMap((error) =>
          Effect.gen(function* () {
            if (error !== null && !handle.closed) yield* Effect.logWarning(`Claude Code stopped ${causeLine(error)}`)
            if (handle.closed || live !== handle) return
            live = null
            if (turn === null) return
            finish(turn)
            turn = null
            emit(otherError(`Claude Code ${shortReason(error)}. Try again.`))
            emit({ kind: "turnEnded", reason: "error" })
          })
        ))

      const startQuery = Effect.fn("ChatAgent.startQuery")(function* (found: Found, extra: Partial<Options>) {
        const input = inbox()
        const { all, servers, fixed } = yield* planFor(found)
        let self: Live | null = null
        const query = yield* sdkCall(() => sdk.query(input.messages, optionsFor(found, extra, { model, effort }, servers, () => self)), "Claude Code didn't start.")
        const handle: Live = { query, input, closed: false, model, effort, servers: Object.keys(servers), found: all, fixed, asked: new Set() }
        self = handle
        live = handle
        yield* Effect.forkIn(pump(handle), scope)
        return handle
      })

      /**
       * Ends the live query (and its `claude`); a running turn ends as stopped, its writes stop, and an open card
       * closes. Approvals not yet claimed lapse.
       */
      const closeLive = Effect.sync(() => {
        cards.closeAll()
        book.clear()
        turn?.aborts.abort()
        const handle = live
        if (handle === null) return
        live = null
        if (turn !== null) {
          turn = null
          awaitLate()
          emit({ kind: "turnEnded", reason: "stopped" })
        }
        closeHandle(handle)
      })
      yield* Effect.addFinalizer(() => closeLive)

      /**
       * Signed in or not, from `accountInfo()` of a short query that sends nothing and saves nothing: always a fresh
       * one, which reads the sign-in as it is now (the live query's is what it read when it started). It runs on the
       * default model and effort: a claude too old for the pick would otherwise fail it and never say who's signed in.
       */
      const signedIn = (found: Found) =>
        Effect.tryPromise({
          try: async (signal) => {
            const input = inbox()
            const on = { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT }
            const probe: Live = { query: sdk.query(input.messages, optionsFor(found, { persistSession: false }, on)), input, closed: false, ...on, servers: [], found: [], fixed: "", asked: new Set() }
            signal.addEventListener("abort", () => closeHandle(probe))
            try {
              return await probe.query.accountInfo()
            } finally {
              closeHandle(probe)
            }
          },
          catch: (cause) => new SdkFailed({ message: "Claude Code didn't answer.", cause }),
        }).pipe(
          // shortcut: 10 s for a claude to say who's signed in, then its probe is closed; a setting if one needs more.
          Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail(new SdkFailed({ message: "Claude Code didn't answer.", cause: new Error("no answer in 10 seconds") })) }),
          Effect.tapError((e) => Effect.logWarning(`${e.message} ${causeLine(e.cause)}`)),
          Effect.map((info) => info.tokenSource !== "none" || info.apiKeySource !== undefined),
        )

      const status = Effect.fn("ChatAgent.status")(function* () {
        const probe = yield* Effect.promise(config.findClaude)
        claude = probe.kind === "found" ? probe : null
        ready = false
        // Settings says again whether the servers switched on can load: Retry after claude update clears "Needs …".
        if (serverNames.length > 0) emitServers(yield* Effect.promise(config.readMcpServers))
        // A claude that's gone, broken or too old can't carry on the chat's query either.
        if (probe.kind !== "found") yield* closeLive
        if (probe.kind === "not-found") return emit({ kind: "status", status: "not-found", detail: STATUS_TEXT["not-found"], claude: null })
        if (probe.kind === "cannot-start") {
          return emit({ kind: "status", status: "cannot-start", detail: `Claude Code at ${probe.path} doesn't start: ${probe.detail}`, claude: null })
        }
        const info = { path: probe.path, version: probe.version }
        if (probe.kind === "outdated") {
          return emit({
            kind: "status",
            status: "outdated",
            detail: `Claude Code ${probe.version} is older than ${CLAUDE_FLOOR}. Run claude update in a terminal, then Retry.`,
            claude: info,
          })
        }
        const answer = yield* Effect.result(signedIn(probe))
        if (answer._tag === "Failure") {
          yield* closeLive
          return emit({ kind: "status", status: "cannot-start", detail: `Claude Code at ${probe.path} ${shortReason(answer.failure.cause)}.`, claude: info })
        }
        ready = answer.success
        emit({ kind: "status", status: ready ? "ready" : "signed-out", detail: ready ? null : STATUS_TEXT["signed-out"], claude: info })
      })

      /** The workspace's board state, following its event stream from the first message about it. */
      const boardState = Effect.fn("ChatAgent.boardState")(function* (workspaceId: string) {
        if (board?.workspaceId === workspaceId) {
          // Reconnecting, its state may be stale, and tools would fail: follow catches up when it's back.
          if (board.connection !== "live") return yield* new BoardUnreachable()
          return board.state
        }
        if (boardFiber !== null) yield* Fiber.interrupt(boardFiber)
        board = null
        const first = yield* Deferred.make<void>()
        boardFiber = yield* Effect.forkIn(
          Stream.runForEach(follow(sourceFromClient(client), { scope: { workspaceId } }), (synced) =>
            Effect.andThen(
              Effect.sync(() => (board = { workspaceId, state: synced.state, connection: synced.connection })),
              Deferred.succeed(first, undefined),
            )).pipe(
              // follow retries every failure itself; this keeps a defect in it off stdout, and the next message starts over.
              Effect.catchCause((cause) => Effect.andThen(Effect.logWarning("Board stream stopped", cause), Effect.sync(() => {
                board = null
              }))),
            ),
          scope,
        )
        // shortcut: 10 s for the first snapshot (follow keeps retrying behind it); make it a setting if a slow box needs more.
        // A workspace the board doesn't have never sends one: stop following it, so it fails once and is done.
        const fiber = boardFiber
        yield* Effect.timeoutOrElse(Deferred.await(first), {
          duration: "10 seconds",
          orElse: () => Effect.andThen(Fiber.interrupt(fiber), Effect.fail(new BoardUnreachable())),
        })
        return board!.state
      })

      /** A new query for the open thread: resume its transcript when it has one, else start it with its id and title. */
      const queryFor = Effect.fn("ChatAgent.queryFor")(function* (found: Found, firstText: string) {
        if (!started) started = (yield* sdkCall(() => sdk.getSessionMessages(sessionId, cwd), "Can't read this chat.")).length > 0
        return yield* startQuery(found, started ? { resume: sessionId } : { sessionId, title: pendingTitle ?? threadTitle(firstText) })
      })

      /**
       * The live query on the model and effort picked now: switched in place between replies, or, when the SDK turns
       * that down, closed and started again on the same thread. New instructions or servers always start it again.
       */
      const onPicked = Effect.fn("ChatAgent.onPicked")(function* (found: Found, handle: Live, firstText: string) {
        if (handle.fixed !== (yield* planFor(found)).fixed) {
          if (live === handle) live = null
          closeHandle(handle)
          return yield* queryFor(found, firstText)
        }
        if (handle.model === model && handle.effort === effort) return handle
        const wanted = { model, effort }
        // Each one noted as soon as it took, so the handle never claims a switch that didn't happen, or misses one that did.
        const switched = yield* Effect.result(sdkCall(async () => {
          if (handle.model !== wanted.model) {
            await handle.query.setModel(wanted.model)
            handle.model = wanted.model
          }
          if (handle.effort !== wanted.effort) {
            await handle.query.applyFlagSettings({ effortLevel: wanted.effort })
            handle.effort = wanted.effort
          }
        }, "Claude Code didn't switch models."))
        if (switched._tag === "Success") return handle
        if (live === handle) live = null
        closeHandle(handle)
        return yield* queryFor(found, firstText)
      })

      const send = Effect.fn("ChatAgent.send")(function* (command: Extract<ChatCommand, { kind: "send" }>) {
        if (turn !== null) return emit(otherError("A reply is still running. Stop it first."))
        if (mode !== "live") return emit(otherError("This chat can't continue. Start a new chat from here."))
        // A claude too old for the servers switched on is looked up again each message, so claude update needs no Retry.
        if (!ready || (claude !== null && serverNames.length > 0 && !atLeast(claude.version, MCP_FLOOR))) yield* status()
        if (!ready || claude === null) return
        const state = yield* Effect.result(boardState(command.workspaceId))
        if (state._tag === "Failure") return emit({ kind: "error", error: "board", message: "Can't reach the Cello board.", resetsAt: null })
        chatScope = { workspaceId: command.workspaceId, projectKey: command.projectKey, taskKey: command.taskKey, page: command.page ?? null }
        const text = [seed, boardContext(state.success, chatScope, config.now(), config.timeZone, config.flavor), command.text].filter(Boolean).join("\n\n")
        const handle = yield* onPicked(claude, live ?? (yield* queryFor(claude, command.text)), command.text)
        if (!announced) {
          announced = true
          emit({ kind: "threadOpened", sessionId, mode, items: [] })
        }
        turn = { aborts: new AbortController(), messageId: "", stopping: false, error: null, resetsAt: null }
        // The files the desktop app saved for it (CEL-245): images and PDFs shown, all of them listed with their paths.
        const files = loadFiles(filesDir, command.attached ?? [])
        const chips = files.map(({ file }) => ({ name: file.name, type: file.type, size: file.size }))
        emit({ kind: "userMessage", id: crypto.randomUUID(), text: command.text, ...(chips.length > 0 ? { files: chips } : {}) })
        handle.input.push(messageContent(text, files))
      }, reported)

      const stop = Effect.fn("ChatAgent.stop")(function* () {
        if (turn === null || live === null) return
        turn.stopping = true
        // interrupt() aborts the open card's signal too; closing it first keeps the order the panel sees. A write
        // already approved stops before its next RPC, whether or not the SDK aborts its handler.
        cards.closeAll()
        turn.aborts.abort()
        const handle = live
        yield* Effect.ignore(Effect.tryPromise(() => handle.query.interrupt()))
      })

      const decide = Effect.fn("ChatAgent.decide")(function* (command: Extract<ChatCommand, { kind: "decide" }>) {
        cards.decide(command.requestId, command.allow, command.items)
      })

      const setApprovalMode = Effect.fn("ChatAgent.setApprovalMode")(function* (next: ApprovalMode) {
        if (next === approvalMode) return
        approvalMode = next
        emit({ kind: "approvalModeChanged", mode: next })
      })

      const setModel = Effect.fn("ChatAgent.setModel")(function* (nextModel: ChatModel, nextEffort: ChatEffort) {
        if (nextModel === model && nextEffort === effort) return
        model = nextModel
        effort = nextEffort
        emit({ kind: "modelChanged", model, effort })
      })

      const setInstructions = Effect.fn("ChatAgent.setInstructions")(function* (text: string) {
        instructions = text
      })

      /**
       * Only names: each is loaded from the user's config at the next query, and a name it doesn't have loads nothing.
       * The desktop app sends it to each new child, so the list reaches Settings as the child starts.
       */
      const setMcpServers = Effect.fn("ChatAgent.setMcpServers")(function* (names: ReadonlyArray<string>, reads: ReadonlyArray<string>, tools: ReadonlyArray<AllowedTool> = []) {
        serverNames = names
        serverReads = reads.filter((n) => names.includes(n))
        serverTools = toolsOf(tools, names)
        // A server still on keeps what Claude Code last said of it; one switched off has nothing to say.
        for (const name of serverStatuses.keys()) if (!names.includes(name)) serverStatuses.delete(name)
        emitServers(yield* Effect.promise(config.readMcpServers))
      })

      const refreshMcpServers = Effect.fn("ChatAgent.refreshMcpServers")(function* () {
        emitServers(yield* Effect.promise(config.readMcpServers))
      })

      /** Switches the panel to `id`: nothing changes until everything it needs was read. */
      const swapTo = (id: string, isNew: boolean) =>
        Effect.andThen(closeLive, Effect.sync(() => {
          sessionId = id
          pendingTitle = null
          started = !isNew
          listed = !isNew
          announced = false
          mode = "live"
          resultSent.clear()
          book.clear()
        }))

      const newChat = Effect.fn("ChatAgent.newChat")(function* (from: string | undefined) {
        const earlier = from === undefined ? null : seedText(itemsOf(yield* sdkCall(() => sdk.getSessionMessages(from, cwd), "Can't read that chat.")))
        yield* swapTo(crypto.randomUUID(), true)
        seed = earlier || null
        announced = true
        emit({ kind: "threadOpened", sessionId, mode, items: [] })
      }, reported)

      const openThread = Effect.fn("ChatAgent.openThread")(function* (id: string) {
        const messages = yield* sdkCall(() => sdk.getSessionMessages(id, cwd), "Can't read that chat.")
        yield* swapTo(id, false)
        seed = null
        if (!ready) yield* status()
        let resumed = false
        if (ready && claude !== null) {
          // A transcript Claude Code pruned, or can't read any more, fails here.
          const handle = yield* startQuery(claude, { resume: id })
          // shortcut: 10 s for claude to load the transcript; one that takes longer counts as not resumed.
          resumed = yield* Effect.promise(() => handle.query.initializationResult().then(() => true, () => false)).pipe(
            Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.succeed(false) }),
          )
          if (!resumed) {
            if (live === handle) live = null
            closeHandle(handle)
          }
        }
        mode = resumed || (!ready && messages.length > 0) ? "live" : messages.length > 0 ? "read-only" : "expired"
        announced = true
        emit({ kind: "threadOpened", sessionId: id, mode, items: itemsOf(messages) })
      }, reported)

      const listThreads = Effect.fn("ChatAgent.listThreads")(function* () {
        yield* emitThreads
      }, reported)

      const renameThread = Effect.fn("ChatAgent.renameThread")(function* (id: string, title: string) {
        if (id === sessionId && !started) pendingTitle = title
        yield* Effect.ensuring(
          reported(unlessGone(sdkCall(() => sdk.renameSession(id, title, cwd), "Can't rename that chat."))),
          reported(emitThreads),
        )
      })

      const deleteThread = Effect.fn("ChatAgent.deleteThread")(function* (id: string) {
        if (id === sessionId) yield* newChat(undefined)
        yield* Effect.ensuring(
          reported(unlessGone(sdkCall(() => sdk.deleteSession(id, cwd), "Can't delete that chat."))),
          reported(emitThreads),
        )
      })

      return ChatAgent.of({
        status,
        send,
        stop,
        decide,
        setApprovalMode,
        setModel,
        setInstructions,
        setMcpServers,
        refreshMcpServers,
        newChat,
        listThreads,
        openThread,
        renameThread,
        deleteThread,
      })
    }))
}
