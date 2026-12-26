// Cello chat's messages (CEL-153). The panel sends ChatCommands to the desktop app's main process (IPC), which
// passes them to `cello chat serve` as NDJSON on its stdin; the child answers with ChatEvents on stdout, which
// travel back the same way. Both ends check what they read with the parsers here. `applyChatEvent` builds the
// panel's state from the events: the web panel runs it, and ChatHost runs it to resend the state after a reload.
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { PROJECT_KEY, TASK_KEY } from "./taskKey.ts"

/** Text with something in it besides spaces. */
const Text = (max: number) => Schema.String.check(Schema.isBetweenLength(1, max), Schema.isPattern(/\S/))
/** An id from the panel: bounded, since it can land in the prompt or a lookup. */
const Id = Text(100)
/** Session ids are UUIDs: they name files on disk, so nothing else gets through. */
const SessionId = Schema.String.check(Schema.isUUID())
const decodeSessionId = Schema.decodeUnknownOption(SessionId)

/** Whether `text` can name a thread (a UUID): the board checks a `/chat/<id>` address before asking for it. */
export const isSessionId = (text: string): boolean => Option.isSome(decodeSessionId(text))

/** A user message's longest text. */
export const MAX_MESSAGE = 8_000
/** A thread title's longest text. */
export const MAX_TITLE = 60

/** How many files one message carries (CEL-245). */
export const MAX_CHAT_FILES = 10
/** A file's largest size: the board's upload cap, so any of them can go on a task or a page. */
export const MAX_CHAT_FILE_BYTES = 50 * 1024 * 1024
/** The image the model sees, when the panel made a smaller one: the API takes images up to 5 MB. */
export const MAX_VIEW_BYTES = 5 * 1024 * 1024

/** A file as a message shows it: its name, its type, how big. */
export const ChatFileInfo = Schema.Struct({ name: Schema.String, type: Schema.String, size: Schema.Number })
export type ChatFileInfo = typeof ChatFileInfo.Type

/**
 * A file the desktop app saved for a message (CEL-245), in the chat's `files` folder: `path` and `view` are from that
 * folder. `view`: a smaller copy of an image for the model to see, when the panel made one. Only ChatHost writes these
 * into a send: a page names its files by `id`, so it can't point the child at any other file on the Mac.
 */
export const AttachedFile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  size: Schema.Number,
  path: Schema.String,
  view: Schema.optionalKey(Schema.String),
})
export type AttachedFile = typeof AttachedFile.Type

/** A pasted, dropped or picked file, from the panel to the app (`chat.attach`), before any message names it. */
export const ChatAttach = Schema.Struct({
  name: Schema.String.check(Schema.isBetweenLength(1, 255)),
  type: Schema.String.check(Schema.isMaxLength(255)),
  bytes: Schema.Uint8Array.check(Schema.makeFilter((b) => b.byteLength > 0 && b.byteLength <= MAX_CHAT_FILE_BYTES)),
  view: Schema.optionalKey(Schema.Uint8Array.check(Schema.makeFilter((b) => b.byteLength > 0 && b.byteLength <= MAX_VIEW_BYTES))),
})
export type ChatAttach = typeof ChatAttach.Type
const decodeAttach = Schema.decodeUnknownOption(ChatAttach)

/** The attach request, or null for anything that isn't one. */
export const parseChatAttach = (value: unknown): ChatAttach | null => Option.getOrNull(decodeAttach(value))

/**
 * `ask`: every write shows a card. `auto`: a tool of kind write runs at once; a destructive one (an archive, a delete)
 * still asks. `full` (Full access, CEL-257): nothing asks, a call to one of the user's MCP servers included. ChatHost
 * turns it on only after the desktop's own dialog.
 */
export const ApprovalMode = Schema.Literals(["ask", "auto", "full"])
export type ApprovalMode = typeof ApprovalMode.Type

/** Claude Code's model aliases: each follows Claude Code's current model of that kind. */
export const ChatModel = Schema.Literals(["sonnet", "opus", "haiku"])
export type ChatModel = typeof ChatModel.Type
/** The Agent SDK's effort levels (0.3.333's EffortLevel). A model without a level runs the nearest one it has. */
export const ChatEffort = Schema.Literals(["low", "medium", "high", "xhigh", "max"])
export type ChatEffort = typeof ChatEffort.Type
export const isApprovalMode = Schema.is(ApprovalMode)
export const isChatModel = Schema.is(ChatModel)
export const isChatEffort = Schema.is(ChatEffort)
export const DEFAULT_MODEL: ChatModel = "sonnet"
export const DEFAULT_EFFORT: ChatEffort = "low"

/** Custom instructions' longest text (CEL-241): they go into every query's system prompt. */
export const MAX_INSTRUCTIONS = 8_000
/** How many MCP servers chat may load (CEL-241). */
export const MAX_MCP_SERVERS = 50
/** The first Claude Code that takes MCP servers over stdin (the SDK's `mcpServersDelivery: "initialize"`). */
export const MCP_FLOOR = "2.1.326"

/** An MCP server's name as Claude Code's config may hold it: a name from the panel never names anything else. */
const ServerName = Schema.String.check(Schema.isBetweenLength(1, 100))
const ServerNames = Schema.Array(ServerName).check(Schema.isMaxLength(MAX_MCP_SERVERS))

/**
 * An MCP server from the user's Claude Code config (CEL-241), as the panel may see it: its name, how it connects,
 * and only the command's name or the URL's host. Never its arguments, env or headers, which can hold secrets.
 * `transport` null: a type chat can't load. `status`: `off` not switched on; `waiting` switched on, no chat has
 * started since; `connected`, `failed`, `needs-auth`, `pending` as Claude Code reports it; `unsupported` a type
 * or a name chat can't load; `reserved` named `cello`, which is Cello's own; `missing` switched on but gone from
 * the config; `outdated` switched on, but the Claude Code found is too old to load it.
 */
/** The MCP servers switched on, and those of them whose reads run without asking. */
export interface ServerChoice {
  readonly names: ReadonlyArray<string>
  readonly reads: ReadonlyArray<string>
}

/** One of Settings' switches flipped (`switchMcpServer`). */
export interface ServerSwitch {
  readonly name: string
  readonly which: "server" | "reads"
  readonly on: boolean
}

/** `choice` with one switch flipped: a server switched off loses its reads too, and reads count only for a server on. */
export const withSwitch = (choice: ServerChoice, { name, which, on }: ServerSwitch): ServerChoice => {
  const without = (list: ReadonlyArray<string>) => list.filter((n) => n !== name)
  if (which === "reads") return { names: choice.names, reads: on && choice.names.includes(name) ? [...without(choice.reads), name] : without(choice.reads) }
  return on ? { names: [...without(choice.names), name], reads: choice.reads } : { names: without(choice.names), reads: without(choice.reads) }
}

/** What `after` lets chat do that `before` didn't: servers switched on, and servers whose reads now run without asking. */
export const widened = (before: ServerChoice, after: ServerChoice) => ({
  on: after.names.filter((name) => !before.names.includes(name)),
  reads: after.reads.filter((name) => after.names.includes(name) && !before.reads.includes(name)),
})

/** The most tools chat runs without asking (CEL-253). */
export const MAX_ALLOWED_TOOLS = 200

/**
 * A plain MCP tool name: letters, digits, `_`, `-` and `.`, as MCP's tool names are. Only such a tool can be always
 * allowed, so the name its card shows (hidden characters written out) is the name it runs under.
 */
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/
export const isAllowableTool = (name: string): boolean => TOOL_NAME.test(name)

const ToolName = Schema.String.check(Schema.isPattern(TOOL_NAME))

/** A tool of one of the user's servers that runs without a card, whatever it says of itself (CEL-253). */
export const AllowedTool = Schema.Struct({ server: ServerName, tool: ToolName })
export type AllowedTool = typeof AllowedTool.Type
const AllowedTools = Schema.Array(AllowedTool).check(Schema.isMaxLength(MAX_ALLOWED_TOOLS))

/** One tool always allowed, or not (`allowMcpTool`). */
export interface ToolSwitch {
  readonly server: string
  readonly tool: string
  readonly on: boolean
}

const sameTool = (a: AllowedTool, b: AllowedTool) => a.server === b.server && a.tool === b.tool

/** The tools of servers in `names`: a server switched off loses its tools. */
export const toolsOf = (tools: ReadonlyArray<AllowedTool>, names: ReadonlyArray<string>): ReadonlyArray<AllowedTool> =>
  tools.filter((t) => names.includes(t.server))

/** `tools` with one switched: on only for a server in `names`, and once. */
export const withTool = (tools: ReadonlyArray<AllowedTool>, names: ReadonlyArray<string>, { server, tool, on }: ToolSwitch): ReadonlyArray<AllowedTool> => {
  const without = tools.filter((t) => !sameTool(t, { server, tool }))
  return on && names.includes(server) ? [...without, { server, tool }] : without
}

/** Whether `tools` has this one. */
export const isAllowed = (tools: ReadonlyArray<AllowedTool>, server: string, tool: string): boolean => tools.some((t) => sameTool(t, { server, tool }))

export const McpServerInfo = Schema.Struct({
  name: Schema.String,
  transport: Schema.NullOr(Schema.Literals(["stdio", "http", "sse"])),
  summary: Schema.String,
  status: Schema.Literals(["off", "waiting", "connected", "failed", "needs-auth", "pending", "unsupported", "reserved", "missing", "outdated"]),
})
export type McpServerInfo = typeof McpServerInfo.Type

/**
 * The page the chat is sent from (CEL-252), besides the task: a milestone by id or a doc by slug, in the message's
 * project. It goes into `<board_context>` by its name on the board, so the text here is only a key to look up.
 */
export const ChatPage = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("milestone"), id: Id }),
  Schema.Struct({ kind: Schema.Literal("doc"), slug: Id }),
])
export type ChatPage = typeof ChatPage.Type

export const ChatCommand = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("status") }),
  Schema.Struct({
    kind: Schema.Literal("send"),
    text: Text(MAX_MESSAGE),
    workspaceId: Id,
    /** The panel's project; null for all projects. */
    projectKey: Schema.NullOr(Schema.String.check(Schema.isPattern(new RegExp(PROJECT_KEY.source, "i")))),
    /** The task open in the viewer. It goes into `<board_context>`, so only a real key's shape gets through. */
    taskKey: Schema.NullOr(Schema.String.check(Schema.isMaxLength(30), Schema.isPattern(new RegExp(TASK_KEY.source, "i")))),
    /** The milestone or doc page it was sent from (CEL-252). An app from before drops it. */
    page: Schema.optionalKey(Schema.NullOr(ChatPage)),
    /** The page's: the ids `chat.attach` answered with (CEL-245). */
    files: Schema.optionalKey(Schema.Array(Id).check(Schema.isMaxLength(MAX_CHAT_FILES))),
    /** ChatHost's to the child: those files as it saved them. One from a page is dropped. */
    attached: Schema.optionalKey(Schema.Array(AttachedFile).check(Schema.isMaxLength(MAX_CHAT_FILES))),
  }),
  Schema.Struct({ kind: Schema.Literal("stop") }),
  /** Approve (`allow`) with `items`, the indexes of the rows left checked (left out: all of them), or cancel. */
  Schema.Struct({
    kind: Schema.Literal("decide"),
    requestId: Id,
    allow: Schema.Boolean,
    items: Schema.optionalKey(Schema.Array(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))).check(Schema.isMaxLength(100))),
  }),
  /** `seed`: "Start a new chat from here" passes the old thread. */
  Schema.Struct({ kind: Schema.Literal("newChat"), seed: Schema.optionalKey(SessionId) }),
  Schema.Struct({ kind: Schema.Literal("listThreads") }),
  Schema.Struct({ kind: Schema.Literal("openThread"), sessionId: SessionId }),
  Schema.Struct({ kind: Schema.Literal("renameThread"), sessionId: SessionId, title: Text(MAX_TITLE) }),
  Schema.Struct({ kind: Schema.Literal("deleteThread"), sessionId: SessionId }),
  /** ChatHost's own; never reaches the child. */
  Schema.Struct({ kind: Schema.Literal("setEnabled"), on: Schema.Boolean }),
  /** From the next write call on; a card already open still waits for its decision. ChatHost saves it. */
  Schema.Struct({ kind: Schema.Literal("setApprovalMode"), mode: ApprovalMode }),
  /** From the next message on; a reply already running keeps its model. ChatHost saves it. */
  Schema.Struct({ kind: Schema.Literal("setModel"), model: ChatModel, effort: ChatEffort }),
  /** Added after Cello's own prompt, from the next message on (CEL-241). ChatHost saves it. Empty: none. */
  Schema.Struct({ kind: Schema.Literal("setInstructions"), text: Schema.String.check(Schema.isMaxLength(MAX_INSTRUCTIONS)) }),
  /**
   * ChatHost's to the child: the MCP servers switched on, by name, from the next message on (CEL-241). Only names:
   * the child loads each from the user's Claude Code config, so no command can hand it a command line, URL or header.
   * `reads`: the servers whose calls that only read run without a card ("Reads run without asking"); only names in
   * `names` count. ChatHost ignores one from a board page, which sends `switchMcpServer`.
   */
  Schema.Struct({
    kind: Schema.Literal("setMcpServers"),
    names: ServerNames,
    reads: ServerNames,
    /** The tools that run without a card (CEL-253); only those of servers in `names` count. Left out: none. */
    tools: Schema.optionalKey(AllowedTools),
  }),
  /**
   * "Always run this tool without asking" on a card, or taken off in Settings (CEL-253). ChatHost's own, like
   * `switchMcpServer`: allowing one waits for its dialog.
   */
  Schema.Struct({ kind: Schema.Literal("allowMcpTool"), server: ServerName, tool: ToolName, on: Schema.Boolean }),
  /**
   * One of Settings' switches (CEL-241): a server (`server`) or its "Reads run without asking" (`reads`), on or off.
   * ChatHost's own: it applies the change to the servers as they stand, after its dialog when it widens what chat may
   * do, saves them and tells the child.
   */
  Schema.Struct({ kind: Schema.Literal("switchMcpServer"), name: ServerName, which: Schema.Literals(["server", "reads"]), on: Schema.Boolean }),
  /** Reads the Claude Code config again and says what it found (an `mcpServers` event). */
  Schema.Struct({ kind: Schema.Literal("refreshMcpServers") }),
])
export type ChatCommand = typeof ChatCommand.Type

export const ChatStatus = Schema.Literals(["off", "not-found", "cannot-start", "signed-out", "outdated", "ready", "stopped"])
export type ChatStatus = typeof ChatStatus.Type

/**
 * The agent's tools that only read (the MCP tools of kind read, CEL-244); the panel folds their rows into one line.
 * Every other Cello tool writes: its row lists what it did. LEGACY_READ_TOOLS: reads before CEL-244, in old threads.
 */
export const READ_TOOLS = [
  "cello_context",
  "cello_search",
  "cello_related",
  "task_list",
  "task_get",
  "label_list",
  "milestone_list",
  "doc_list",
  "doc_get",
  "activity_list",
] as const
export const LEGACY_READ_TOOLS = ["search"] as const

/** Whether a Cello tool only reads, by its name, old threads' names too. */
export const isReadTool = (tool: string): boolean => (READ_TOOLS as ReadonlyArray<string>).includes(tool) || (LEGACY_READ_TOOLS as ReadonlyArray<string>).includes(tool)

/** A write's result when its card was cancelled: the agent reads it, and the panel hides the row (the card's line shows it). */
export const CARD_CANCELLED = "Cancelled by Lucas; ask how to narrow it."
/** A write's result when its card closed undecided (chat stopped, another thread, the turn ended). */
export const CARD_CLOSED = "The card closed before Lucas decided (chat stopped or moved on). Ask again if it's still wanted."
/** A write's result when its handler ran with no approval recorded for it. */
export const NOT_APPROVED = "This change wasn't approved."
/** A call to one of the user's MCP servers that Lucas denied on its card (CEL-241). */
export const EXTERNAL_DENIED = "Denied by Lucas. Don't call it again; ask what he wants instead."

/** Whether a failed write's text is one of the denials above: not an error to show, since its card already says how it ended. */
export const isWriteDenial = (text: string): boolean => {
  const trimmed = text.trim()
  return trimmed === CARD_CANCELLED || trimmed === CARD_CLOSED || trimmed === NOT_APPROVED || trimmed === EXTERNAL_DENIED
}

/**
 * What a write tool did, item by item: a write row (a `tool` item of a write tool) renders `done` as one line each
 * ("Moved CEL-12 to In Progress", "Created THAI-41 in Backlog", "Commented on CEL-3", "Archived CEL-9"), then
 * `failed` (the item that stopped the batch, and why), then `notRun` (keys, or titles for creates, never tried).
 */
export const ItemResult = Schema.Struct({
  /** `movedTo`: the column, when moving it there was the item's whole change. */
  done: Schema.Array(Schema.Struct({ key: Schema.String, title: Schema.String, link: Schema.String, summary: Schema.String, movedTo: Schema.optionalKey(Schema.String) })),
  failed: Schema.NullOr(Schema.Struct({ key: Schema.String, message: Schema.String })),
  notRun: Schema.Array(Schema.String),
})
export type ItemResult = typeof ItemResult.Type

const decodeItemResult = Schema.decodeUnknownOption(Schema.fromJsonString(ItemResult))

/** A write tool's result text (its JSON), or null: how a reopened thread gets its write rows back. */
export const parseItemResult = (text: string): ItemResult | null => Option.getOrNull(decodeItemResult(text))

/**
 * What a write that isn't a task batch made or changed (CEL-254): a milestone or a page, with its project's key.
 * Its row links to it; Chat home's docked board opens it only when `created` (made, not edited or closed).
 * `name`: the milestone's name or the page's title.
 */
export const WriteRef = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("milestone"), id: Schema.String, projectKey: Schema.String, name: Schema.String, created: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("doc"), projectKey: Schema.String, slug: Schema.String, name: Schema.String, created: Schema.Boolean }),
])
export type WriteRef = typeof WriteRef.Type

export const ChatItem = Schema.Union([
  /** `files`: what was attached to it (CEL-245). */
  Schema.Struct({ kind: Schema.Literal("user"), text: Schema.String, files: Schema.optionalKey(Schema.Array(ChatFileInfo)) }),
  /** `id`: the model's message, so streamed text lands in its own row. */
  Schema.Struct({ kind: Schema.Literal("assistant"), id: Schema.String, text: Schema.String }),
  /**
   * `ok`: null while it runs; false when it failed or its reply ended first. `server`: a call to one of the user's
   * MCP servers (CEL-241), `tool` its tool's name there; its summary is untrusted text, shown as plain text.
   */
  Schema.Struct({
    kind: Schema.Literal("tool"),
    toolUseId: Schema.String,
    tool: Schema.String,
    summary: Schema.String,
    ok: Schema.NullOr(Schema.Boolean),
    items: Schema.NullOr(ItemResult),
    server: Schema.optionalKey(Schema.String),
    ref: Schema.optionalKey(WriteRef),
  }),
  /** `auto`: applied without asking (approval mode `auto` or `full`). `external`: a call to one of the user's MCP servers. */
  Schema.Struct({
    kind: Schema.Literal("card"),
    title: Schema.String,
    outcome: Schema.Literals(["approved", "cancelled", "closed"]),
    auto: Schema.optionalKey(Schema.Boolean),
    external: Schema.optionalKey(Schema.Boolean),
  }),
])
export type ChatItem = typeof ChatItem.Type

/**
 * A write waiting for approval; one card is open at a time, the next comes after it's decided. `title`: "Move 3
 * tasks to Backlog". `verb`: the approve button's ("Move", "Create", "Change", "Comment on", "Archive"), followed by
 * what stays checked ("Move 2 tasks", "Comment on CEL-3"). One row per item: `key` null for a new task; `changes`
 * the fields it changes, before and after, read from the board just now (null: none). Fields: column, labels,
 * milestone, title, description, priority, due date, parent, place, comment. A comment or a new description has
 * `to` as its first line, `body` as the whole text (shown in full: it's what gets written) and `links`, every link
 * and image address in it, listed so a planted one can't hide; a description's `from` is the current one, cut.
 * `decide` answers with the `index`es left checked. `auto`: approval mode `auto` or `full` applied it with every row, no
 * decision asked; its `approvalResolved` follows at once, and the tool row shows how it went. `plain`: a write that
 * isn't a task's (a milestone, label, page, column...): one row whose changes are the fields it sets, nothing to
 * uncheck (CEL-244); a page from before reads it as a card with one row.
 */
export const BoardApproval = Schema.Struct({
  kind: Schema.Literal("approvalRequested"),
  requestId: Schema.String,
  toolUseId: Schema.String,
  title: Schema.String,
  verb: Schema.String,
  auto: Schema.optionalKey(Schema.Boolean),
  plain: Schema.optionalKey(Schema.Boolean),
  rows: Schema.Array(Schema.Struct({
    index: Schema.Number,
    key: Schema.NullOr(Schema.String),
    title: Schema.String,
    changes: Schema.Array(Schema.Struct({
      field: Schema.String,
      from: Schema.NullOr(Schema.String),
      to: Schema.NullOr(Schema.String),
      body: Schema.optionalKey(Schema.String),
      links: Schema.optionalKey(Schema.Array(Schema.String)),
    })),
  })),
})
export type BoardApproval = typeof BoardApproval.Type

/** How much of an external call's input a card shows before it has to be opened in full to run. */
export const MAX_CARD_INPUT = 4_000
/** How much of it a card is sent; past this, its start and its last CARD_EDGE characters. */
export const MAX_SENT_INPUT = 64_000
/** How much of each end of a long input a card shows. */
export const CARD_EDGE = 2_000

/**
 * A call to one of the user's MCP servers waiting for approval (CEL-241): its server, its tool, the SDK's label for
 * it when there is one (the server's own words), what its tool says of itself, and its input as formatted JSON with
 * hidden characters written out (`showHidden`). All of it is untrusted text: the card shows it as text. Approval mode
 * `auto` never approves one, and in `full` the call runs with no card at all. `verb` and the empty `rows` are for a page built before these cards: it reads one
 * as a board card, which with no rows can't be approved, only cancelled.
 */
export const ExternalApproval = Schema.Struct({
  kind: Schema.Literal("approvalRequested"),
  requestId: Schema.String,
  toolUseId: Schema.String,
  /** "mcpproxy · call_tool_write". */
  title: Schema.String,
  server: Schema.String,
  tool: Schema.String,
  label: Schema.NullOr(Schema.String),
  /** `read-only`: the tool says it only reads, and asks because its server's reads ask. `none`: it doesn't say so. */
  annotation: Schema.Literals(["read-only", "destructive", "none"]),
  /** All of the input, or its start when it's longer than MAX_SENT_INPUT. */
  input: Schema.String,
  /** The input's end when `input` is only its start. */
  tail: Schema.NullOr(Schema.String),
  /** All of the input's length, in characters. */
  length: Schema.Number,
  verb: Schema.Literal("Run"),
  rows: Schema.Array(Schema.Never),
})
export type ExternalApproval = typeof ExternalApproval.Type

export const ApprovalRequested = Schema.Union([ExternalApproval, BoardApproval])
export type ApprovalRequested = typeof ApprovalRequested.Type

/** Whether a card is for a call to one of the user's MCP servers. */
export const isExternalApproval = (card: ApprovalRequested): card is ExternalApproval => "server" in card

/** `claude`: the one found, when one was. */
const StatusInfo = {
  status: ChatStatus,
  detail: Schema.NullOr(Schema.String),
  claude: Schema.NullOr(Schema.Struct({ path: Schema.String, version: Schema.String })),
}

const ChatError = {
  error: Schema.Literals(["rate-limit", "overloaded", "board", "child-exited", "other"]),
  message: Schema.String,
  /** When a usage limit resets (ms). */
  resetsAt: Schema.NullOr(Schema.Number),
}

const ThreadMode = Schema.Literals(["live", "read-only", "expired"])
const Thread = Schema.Struct({ sessionId: Schema.String, title: Schema.String, updatedAt: Schema.Number })

export const ChatState = Schema.Struct({
  status: Schema.Struct(StatusInfo),
  threads: Schema.Array(Thread),
  sessionId: Schema.NullOr(Schema.String),
  mode: ThreadMode,
  items: Schema.Array(ChatItem),
  running: Schema.Boolean,
  openCard: Schema.NullOr(ApprovalRequested),
  approvalMode: ApprovalMode,
  model: ChatModel,
  effort: ChatEffort,
  /** Custom instructions, empty for none (CEL-241). */
  instructions: Schema.String,
  /** The MCP servers switched on, by name (CEL-241). */
  mcpServers: Schema.Array(Schema.String),
  /** The switched-on servers whose reads run without asking. */
  mcpReads: Schema.Array(Schema.String),
  /** The tools that run without a card (CEL-253). */
  mcpTools: Schema.Array(AllowedTool),
  /** The servers in the user's Claude Code config with each one's status; null until the child has read it. */
  servers: Schema.NullOr(Schema.Array(McpServerInfo)),
  /** The last turn's failure, until the next message. */
  error: Schema.NullOr(Schema.Struct(ChatError)),
})
export type ChatState = typeof ChatState.Type

export const ChatEvent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("status"), ...StatusInfo }),
  /** ChatHost to a reloaded page only. */
  Schema.Struct({ kind: Schema.Literal("snapshot"), state: ChatState }),
  /** Newest first. */
  Schema.Struct({ kind: Schema.Literal("threads"), threads: Schema.Array(Thread) }),
  /** `items`: its past messages, tool rows rebuilt. A new chat opens with none. */
  Schema.Struct({ kind: Schema.Literal("threadOpened"), sessionId: Schema.String, mode: ThreadMode, items: Schema.Array(ChatItem) }),
  Schema.Struct({ kind: Schema.Literal("userMessage"), id: Schema.String, text: Schema.String, files: Schema.optionalKey(Schema.Array(ChatFileInfo)) }),
  Schema.Struct({ kind: Schema.Literal("delta"), messageId: Schema.String, text: Schema.String }),
  /** `server`: a call to one of the user's MCP servers. */
  Schema.Struct({ kind: Schema.Literal("toolStarted"), toolUseId: Schema.String, tool: Schema.String, summary: Schema.String, server: Schema.optionalKey(Schema.String) }),
  Schema.Struct({
    kind: Schema.Literal("toolFinished"),
    toolUseId: Schema.String,
    ok: Schema.Boolean,
    summary: Schema.String,
    commandIds: Schema.Array(Schema.String),
    committed: Schema.Array(Schema.String),
    items: Schema.NullOr(ItemResult),
    ref: Schema.optionalKey(WriteRef),
  }),
  // External first: it would also read as a board card with no rows.
  ExternalApproval,
  BoardApproval,
  Schema.Struct({
    kind: Schema.Literal("approvalResolved"),
    requestId: Schema.String,
    outcome: Schema.Literals(["approved", "cancelled", "closed"]),
    kept: Schema.Number,
  }),
  Schema.Struct({ kind: Schema.Literal("approvalModeChanged"), mode: ApprovalMode }),
  Schema.Struct({ kind: Schema.Literal("modelChanged"), model: ChatModel, effort: ChatEffort }),
  /** ChatHost's own, like the two above (CEL-241). */
  Schema.Struct({ kind: Schema.Literal("instructionsChanged"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("mcpServersChanged"), names: Schema.Array(Schema.String), reads: Schema.Array(Schema.String) }),
  /** ChatHost's own too (CEL-253): the tools that run without a card. */
  Schema.Struct({ kind: Schema.Literal("mcpToolsChanged"), tools: Schema.Array(AllowedTool) }),
  /** The child's: the servers in the user's Claude Code config, at its start, after a refresh and once a chat connects. */
  Schema.Struct({ kind: Schema.Literal("mcpServers"), servers: Schema.Array(McpServerInfo) }),
  Schema.Struct({ kind: Schema.Literal("turnEnded"), reason: Schema.Literals(["done", "stopped", "max-turns", "error"]) }),
  Schema.Struct({ kind: Schema.Literal("error"), ...ChatError }),
])
export type ChatEvent = typeof ChatEvent.Type

const decodeCommand = Schema.decodeUnknownOption(ChatCommand)
const decodeEvent = Schema.decodeUnknownOption(ChatEvent)

/** The command, or null for anything that isn't one. */
export const parseChatCommand = (value: unknown): ChatCommand | null => Option.getOrNull(decodeCommand(value))

/** The event, or null for anything that isn't one. */
export const parseChatEvent = (value: unknown): ChatEvent | null => Option.getOrNull(decodeEvent(value))

export const initialChatState: ChatState = {
  status: { status: "stopped", detail: null, claude: null },
  threads: [],
  sessionId: null,
  mode: "live",
  items: [],
  running: false,
  openCard: null,
  approvalMode: "ask",
  model: DEFAULT_MODEL,
  effort: DEFAULT_EFFORT,
  instructions: "",
  mcpServers: [],
  mcpReads: [],
  mcpTools: [],
  servers: null,
  error: null,
}

/**
 * A state from the desktop app, with an approval mode, model and effort this build knows: the app's main process can
 * be older than the web bundle it loads from the board (none of the three) or newer (one this build doesn't list).
 * Those read as the defaults.
 */
export const withChatDefaults = (state: ChatState): ChatState => ({
  ...state,
  approvalMode: isApprovalMode(state.approvalMode) ? state.approvalMode : initialChatState.approvalMode,
  model: isChatModel(state.model) ? state.model : DEFAULT_MODEL,
  effort: isChatEffort(state.effort) ? state.effort : DEFAULT_EFFORT,
  // An app older than CEL-241 sends none of these.
  instructions: typeof state.instructions === "string" ? state.instructions : "",
  // The defaults' own arrays, so a page can tell an answer from the app (a new array) from a refold.
  mcpServers: Array.isArray(state.mcpServers) ? state.mcpServers : initialChatState.mcpServers,
  mcpReads: Array.isArray(state.mcpReads) ? state.mcpReads : initialChatState.mcpReads,
  mcpTools: Array.isArray(state.mcpTools) ? state.mcpTools : initialChatState.mcpTools,
  servers: Array.isArray(state.servers) ? state.servers : null,
})

/** An open card resolves as "closed": a thread switch, the child's exit, the end of a turn. */
const closeCard = (state: ChatState): ChatState =>
  state.openCard === null ? state : { ...state, openCard: null, items: [...state.items, cardItem(state.openCard, "closed")] }

/** A decided card's line. */
const cardItem = (card: ApprovalRequested, outcome: Extract<ChatItem, { kind: "card" }>["outcome"]): ChatItem =>
  ({ kind: "card", title: card.title, outcome, ...(isExternalApproval(card) ? { external: true } : {}) })

/** The reply is over, however it ended: its card closes and a tool that never finished reads as not done. */
const endReply = (state: ChatState): ChatState => {
  const closed = closeCard(state)
  return { ...closed, running: false, items: closed.items.map((item) => (item.kind === "tool" && item.ok === null ? { ...item, ok: false } : item)) }
}

export const applyChatEvent = (state: ChatState, event: ChatEvent): ChatState => {
  switch (event.kind) {
    case "status": {
      const next = { ...state, status: { status: event.status, detail: event.detail, claude: event.claude } }
      return event.status === "stopped" || event.status === "off" ? endReply(next) : next
    }
    case "snapshot":
      return event.state
    case "threads":
      return { ...state, threads: event.threads }
    case "threadOpened":
      return { ...state, sessionId: event.sessionId, mode: event.mode, items: event.items, running: false, openCard: null, error: null }
    case "userMessage":
      return { ...state, items: [...state.items, { kind: "user", text: event.text, ...(event.files?.length ? { files: event.files } : {}) }], running: true, error: null }
    case "delta": {
      const last = state.items.at(-1)
      return last?.kind === "assistant" && last.id === event.messageId
        ? { ...state, items: [...state.items.slice(0, -1), { ...last, text: last.text + event.text }] }
        : { ...state, items: [...state.items, { kind: "assistant", id: event.messageId, text: event.text }] }
    }
    case "toolStarted": {
      if (state.items.some((item) => item.kind === "tool" && item.toolUseId === event.toolUseId)) return state
      const server = event.server === undefined ? {} : { server: event.server }
      return { ...state, items: [...state.items, { kind: "tool", toolUseId: event.toolUseId, tool: event.tool, summary: event.summary, ok: null, items: null, ...server }] }
    }
    case "toolFinished":
      return {
        ...state,
        items: state.items.map((item) =>
          item.kind === "tool" && item.toolUseId === event.toolUseId
            ? { ...item, ok: event.ok, summary: event.summary, items: event.items, ...(event.ref ? { ref: event.ref } : {}) }
            : item
        ),
      }
    case "approvalRequested":
      // An auto card was approved already: only its line shows, and a card waiting for a decision stays open.
      if (!isExternalApproval(event) && event.auto) return { ...state, items: [...state.items, { kind: "card", title: event.title, outcome: "approved", auto: true }] }
      return { ...closeCard(state), openCard: event }
    case "approvalResolved":
      return state.openCard?.requestId !== event.requestId
        ? state
        : { ...state, openCard: null, items: [...state.items, cardItem(state.openCard, event.outcome)] }
    case "approvalModeChanged":
      return { ...state, approvalMode: event.mode }
    case "modelChanged":
      return { ...state, model: event.model, effort: event.effort }
    case "instructionsChanged":
      return { ...state, instructions: event.text }
    case "mcpServersChanged":
      return { ...state, mcpServers: event.names, mcpReads: event.reads }
    case "mcpToolsChanged":
      return { ...state, mcpTools: event.tools }
    case "mcpServers":
      return { ...state, servers: event.servers }
    case "turnEnded":
      return endReply(state)
    // Only turnEnded and the child's exit end a reply: an error alone (a refused second Send) leaves it running.
    case "error": {
      const failed = { ...state, error: { error: event.error, message: event.message, resetsAt: event.resetsAt } }
      return event.error === "child-exited" ? { ...endReply(failed), status: { ...failed.status, status: "stopped" } } : failed
    }
  }
}
