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

/** A user message's longest text. */
export const MAX_MESSAGE = 8_000
/** A thread title's longest text. */
export const MAX_TITLE = 60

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
  /** `items`: the indexes of the rows left checked; left out, all of them. */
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
])
export type ChatCommand = typeof ChatCommand.Type

export const ChatStatus = Schema.Literals(["off", "not-found", "cannot-start", "signed-out", "outdated", "ready", "stopped"])
export type ChatStatus = typeof ChatStatus.Type

/** What a batch write did: committed in order, the item that stopped it, and those never tried. */
export const ItemResult = Schema.Struct({
  done: Schema.Array(Schema.Struct({ key: Schema.String, title: Schema.String, link: Schema.String, summary: Schema.String })),
  failed: Schema.NullOr(Schema.Struct({ key: Schema.String, message: Schema.String })),
  notRun: Schema.Array(Schema.String),
})
export type ItemResult = typeof ItemResult.Type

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
  Schema.Struct({ kind: Schema.Literal("card"), title: Schema.String, outcome: Schema.Literals(["approved", "cancelled", "closed"]) }),
])
export type ChatItem = typeof ChatItem.Type

const ApprovalRequested = Schema.Struct({
  kind: Schema.Literal("approvalRequested"),
  requestId: Schema.String,
  toolUseId: Schema.String,
  title: Schema.String,
  rows: Schema.Array(Schema.Struct({
    index: Schema.Number,
    key: Schema.NullOr(Schema.String),
    title: Schema.String,
    changes: Schema.Array(Schema.Struct({ field: Schema.String, from: Schema.NullOr(Schema.String), to: Schema.NullOr(Schema.String) })),
  })),
})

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
  error: null,
}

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
      return { ...closeCard(state), openCard: event }
    case "approvalResolved":
      return state.openCard?.requestId !== event.requestId
        ? state
        : { ...state, openCard: null, items: [...state.items, { kind: "card", title: state.openCard.title, outcome: event.outcome }] }
    case "turnEnded":
      return endReply(state)
    // Only turnEnded and the child's exit end a reply: an error alone (a refused second Send) leaves it running.
    case "error": {
      const failed = { ...state, error: { error: event.error, message: event.message, resetsAt: event.resetsAt } }
      return event.error === "child-exited" ? { ...endReply(failed), status: { ...failed.status, status: "stopped" } } : failed
    }
  }
}
