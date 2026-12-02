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

/** `ask`: every write shows a card. `auto`: creates, changes and comments run at once; an archive still asks. */
export const ApprovalMode = Schema.Literals(["ask", "auto"])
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
])
export type ChatCommand = typeof ChatCommand.Type

export const ChatStatus = Schema.Literals(["off", "not-found", "cannot-start", "signed-out", "outdated", "ready", "stopped"])
export type ChatStatus = typeof ChatStatus.Type

/** The agent's tools that only read; the panel folds their rows into one line. */
export const READ_TOOLS = ["task_list", "task_get", "search", "activity_list", "doc_get"] as const
/** The agent's tools that write; each call shows an approval card first, and its row lists what it did. */
export const WRITE_TOOLS = ["task_create", "task_change", "task_comment", "task_archive"] as const

/** A write's result when its card was cancelled: the agent reads it, and the panel hides the row (the card's line shows it). */
export const CARD_CANCELLED = "Cancelled by Lucas; ask how to narrow it."
/** A write's result when its card closed undecided (chat stopped, another thread, the turn ended). */
export const CARD_CLOSED = "The card closed before Lucas decided (chat stopped or moved on). Ask again if it's still wanted."
/** A write's result when its handler ran with no approval recorded for it. */
export const NOT_APPROVED = "This change wasn't approved."

/** Whether a failed write's text is one of the denials above: not an error to show, since its card already says how it ended. */
export const isWriteDenial = (text: string): boolean => {
  const trimmed = text.trim()
  return trimmed === CARD_CANCELLED || trimmed === CARD_CLOSED || trimmed === NOT_APPROVED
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

export const ChatItem = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), text: Schema.String }),
  /** `id`: the model's message, so streamed text lands in its own row. */
  Schema.Struct({ kind: Schema.Literal("assistant"), id: Schema.String, text: Schema.String }),
  /** `ok`: null while it runs; false when it failed or its reply ended first. */
  Schema.Struct({
    kind: Schema.Literal("tool"),
    toolUseId: Schema.String,
    tool: Schema.String,
    summary: Schema.String,
    ok: Schema.NullOr(Schema.Boolean),
    items: Schema.NullOr(ItemResult),
  }),
  /** `auto`: applied without asking (approval mode `auto`). */
  Schema.Struct({ kind: Schema.Literal("card"), title: Schema.String, outcome: Schema.Literals(["approved", "cancelled", "closed"]), auto: Schema.optionalKey(Schema.Boolean) }),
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
 * `decide` answers with the `index`es left checked. `auto`: approval mode `auto` applied it with every row, no
 * decision asked; its `approvalResolved` follows at once, and the tool row shows how it went.
 */
export const ApprovalRequested = Schema.Struct({
  kind: Schema.Literal("approvalRequested"),
  requestId: Schema.String,
  toolUseId: Schema.String,
  title: Schema.String,
  verb: Schema.String,
  auto: Schema.optionalKey(Schema.Boolean),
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
export type ApprovalRequested = typeof ApprovalRequested.Type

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
  Schema.Struct({ kind: Schema.Literal("userMessage"), id: Schema.String, text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("delta"), messageId: Schema.String, text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("toolStarted"), toolUseId: Schema.String, tool: Schema.String, summary: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("toolFinished"),
    toolUseId: Schema.String,
    ok: Schema.Boolean,
    summary: Schema.String,
    commandIds: Schema.Array(Schema.String),
    committed: Schema.Array(Schema.String),
    items: Schema.NullOr(ItemResult),
  }),
  ApprovalRequested,
  Schema.Struct({
    kind: Schema.Literal("approvalResolved"),
    requestId: Schema.String,
    outcome: Schema.Literals(["approved", "cancelled", "closed"]),
    kept: Schema.Number,
  }),
  Schema.Struct({ kind: Schema.Literal("approvalModeChanged"), mode: ApprovalMode }),
  Schema.Struct({ kind: Schema.Literal("modelChanged"), model: ChatModel, effort: ChatEffort }),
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
})

/** An open card resolves as "closed": a thread switch, the child's exit, the end of a turn. */
const closeCard = (state: ChatState): ChatState =>
  state.openCard === null ? state : { ...state, openCard: null, items: [...state.items, { kind: "card", title: state.openCard.title, outcome: "closed" }] }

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
      return { ...state, items: [...state.items, { kind: "user", text: event.text }], running: true, error: null }
    case "delta": {
      const last = state.items.at(-1)
      return last?.kind === "assistant" && last.id === event.messageId
        ? { ...state, items: [...state.items.slice(0, -1), { ...last, text: last.text + event.text }] }
        : { ...state, items: [...state.items, { kind: "assistant", id: event.messageId, text: event.text }] }
    }
    case "toolStarted":
      if (state.items.some((item) => item.kind === "tool" && item.toolUseId === event.toolUseId)) return state
      return { ...state, items: [...state.items, { kind: "tool", toolUseId: event.toolUseId, tool: event.tool, summary: event.summary, ok: null, items: null }] }
    case "toolFinished":
      return {
        ...state,
        items: state.items.map((item) =>
          item.kind === "tool" && item.toolUseId === event.toolUseId ? { ...item, ok: event.ok, summary: event.summary, items: event.items } : item
        ),
      }
    case "approvalRequested":
      // An auto card was approved already: only its line shows, and a card waiting for a decision stays open.
      if (event.auto) return { ...state, items: [...state.items, { kind: "card", title: event.title, outcome: "approved", auto: true }] }
      return { ...closeCard(state), openCard: event }
    case "approvalResolved":
      return state.openCard?.requestId !== event.requestId
        ? state
        : { ...state, openCard: null, items: [...state.items, { kind: "card", title: state.openCard.title, outcome: event.outcome }] }
    case "approvalModeChanged":
      return { ...state, approvalMode: event.mode }
    case "modelChanged":
      return { ...state, model: event.model, effort: event.effort }
    case "turnEnded":
      return endReply(state)
    // Only turnEnded and the child's exit end a reply: an error alone (a refused second Send) leaves it running.
    case "error": {
      const failed = { ...state, error: { error: event.error, message: event.message, resetsAt: event.resetsAt } }
      return event.error === "child-exited" ? { ...endReply(failed), status: { ...failed.status, status: "stopped" } } : failed
    }
  }
}
