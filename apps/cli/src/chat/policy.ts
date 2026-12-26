// Which tool calls Cello chat lets run, and the approvals for writes (CEL-153). canUseTool sees only the calls
// claude's own permission check leaves undecided: a deny rule ends a call first, and an allow rule in settings chat
// can't switch off (managed policy) could skip it. Chat sets no allowedTools and marks its MCP tools `always_ask`,
// and loads no other tools (ChatAgent checks the init message), so in practice each cello call lands here. Reads
// run, by the MCP tool's kind (CEL-244); every write and destructive call shows a card, which approval mode `auto`
// approves at once for a write but never for a destructive call, and `full` (CEL-257) for both. Trust is keyed on the server's `source`, never on the
// name: only an in-process server this process registered says "sdk". No `mcpServer` at all means a claude older than
// the floor.
//
// A write handler runs only what was approved: canUseTool records each approval by its tool call, and the handler
// claims it once. That holds even if a later SDK, or an allow rule, ran a handler without asking canUseTool.
//
// The MCP servers the user switched on (CEL-241) come through `mcpServers` as `dynamic` servers. A call to one runs
// at once only when the user always allows that tool by name (CEL-253), or let that server's reads run without asking
// and its tool says it only reads (runsAtOnce); any other shows a card, in `ask` and `auto` alike. In `full` every one
// runs at once (ChatAgent). No mode changes toolPolicy: a call it denies stays denied.
import type { ApprovalMode, ApprovalRequested, BoardApproval, ExternalApproval } from "@cello/domain/chat"
import { type CelloTool, type ToolKind, TOOLS } from "@cello/mcp/tools"

/** The name claude calls a tool of the `cello` server by. */
export const mcpName = (tool: string): string => `mcp__cello__${tool}`

export type Decision =
  | { readonly behavior: "allow" }
  | { readonly behavior: "deny"; readonly message: string }
  /** A write or destructive call: its card decides. */
  | { readonly behavior: "card"; readonly tool: CelloTool }
  /** A tool of one of the user's servers: runsAtOnce decides, from what the server says of it now. */
  | { readonly behavior: "external"; readonly server: string; readonly tool: string }

/**
 * What to do with a call. `servers`: the user's servers the live query loaded. Only Cello's own in-process server
 * says `sdk`; the user's come as `dynamic` (what `mcpServers` passes), so a configured server of another scope with
 * the same name is refused.
 */
export const toolPolicy = (toolName: string, mcpServer: { readonly name: string; readonly source: string } | undefined, servers: ReadonlyArray<string> = []): Decision => {
  if (mcpServer?.source === "dynamic" && servers.includes(mcpServer.name) && toolName.startsWith(`mcp__${mcpServer.name}__`)) {
    return { behavior: "external", server: mcpServer.name, tool: toolName.slice(`mcp__${mcpServer.name}__`.length) }
  }
  if (mcpServer?.source !== "sdk" || mcpServer.name !== "cello") return { behavior: "deny", message: "Only Cello's board tools and the MCP servers switched on in Settings are available." }
  const tool = TOOLS.find((t) => mcpName(t.name) === toolName)
  if (tool === undefined) return { behavior: "deny", message: "That tool isn't available." }
  return tool.kind === "read" ? { behavior: "allow" } : { behavior: "card", tool }
}

/** What an MCP server says of one of its tools (`mcpServerStatus()`), when it says anything. */
export interface ToolAnnotations {
  readonly readOnly?: boolean
  readonly destructive?: boolean
  readonly openWorld?: boolean
}

/**
 * Whether a call to one of the user's tools runs without a card: only for a server whose reads the user let run
 * without asking (`readsOn`, off by default), and only when the tool itself says it only reads, and not also that it
 * destroys. No annotation, or one that says nothing, asks. Read from the tool's own annotations, so mcpproxy's
 * `call_tool_read` runs and its `call_tool_write` asks, whatever tool either one calls. `allowed`: the user always
 * allows this tool by name (CEL-253), so it runs whatever it says of itself.
 */
export const runsAtOnce = (annotations: ToolAnnotations | undefined, readsOn: boolean, allowed = false): boolean =>
  allowed || (readsOn && annotations?.readOnly === true && annotations.destructive !== true)

/** Whether a call's card approves itself: in `auto` mode, a write but not a destructive call (an archive), which asks; in `full`, both. */
export const appliesAtOnce = (mode: ApprovalMode, kind: ToolKind): boolean => mode === "full" || (mode === "auto" && kind === "write")

/** A write's result when its card was cancelled, closed undecided, or never approved (the panel hides those rows). */
export { CARD_CANCELLED as CANCELLED, CARD_CLOSED as CLOSED, NOT_APPROVED } from "@cello/domain/chat"

/**
 * What was approved for one tool call: the input as approved (a task_update's items carry the versions the card
 * showed) and its command ids' base.
 */
export interface Approval {
  readonly tool: string
  readonly input: unknown
  readonly baseId: string
  /** The rows Lucas unchecked (their keys, or a new task's title): the result tells the model not to retry them. */
  readonly unchecked: ReadonlyArray<string>
  /** The turn's: Stop aborts it, so the write stops even when the SDK doesn't abort its handler. */
  readonly signal?: AbortSignal
}

/** JSON with every object's keys sorted: the same input in any key order reads the same. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)

/**
 * Approvals by tool call. `claim` takes the one recorded for `toolUseId` (the handler's `_meta`), else, with no id,
 * the oldest unclaimed one for this tool with equal input; either way only once, and only for that tool and input.
 */
export const approvalBook = () => {
  const records = new Map<string, Approval & { claimed: boolean }>()
  return {
    record: (toolUseId: string, approval: Approval) => void records.set(toolUseId, { ...approval, claimed: false }),
    claim: (tool: string, toolUseId: string | null, input: unknown): Approval | null => {
      const wanted = canonical(input)
      const fits = (r: Approval & { claimed: boolean }) => !r.claimed && r.tool === tool && canonical(r.input) === wanted
      const record = toolUseId === null ? [...records.values()].find(fits) : records.get(toolUseId)
      if (record === undefined || !fits(record)) return null
      record.claimed = true
      return record
    },
    /** Stop, another thread: approvals not yet claimed lapse. */
    clear: () => records.clear(),
  }
}

export type CardAnswer =
  | { readonly outcome: "approved"; readonly kept: ReadonlyArray<number> }
  | { readonly outcome: "cancelled" | "closed" }
  /** The call was refused before a card showed (a name that matches nothing, a board too old): the sentence says why. */
  | { readonly outcome: "refused"; readonly message: string }

type Card = Omit<BoardApproval, "kind" | "requestId">
export type ExternalCard = Omit<ExternalApproval, "kind" | "requestId" | "verb" | "rows">

/** A card from the board as it is when the call reaches the front, or why the call is refused. */
export type Prepare = () => Promise<{ readonly card: Card } | { readonly deny: string }>

/**
 * Cards, one open at a time: calls that arrive together wait their turn, in the order they came, and each is
 * prepared (read from the board) only when it reaches the front. After an approval the next waits for `written`,
 * so a card shows what the write before it did. `emit` gets each card as it opens and each shown card's outcome;
 * a card closed or refused before it showed leaves no trace. `auto` is asked when the card is about to show, so a
 * mode switch reaches calls already waiting: an auto card takes the same path and is approved with every row as soon
 * as it shows; an open card stays open whatever the mode does. A call to one of the user's servers comes through
 * `askExternal`, whose `auto` is read at the same moment: then it runs with no card and leaves no trace here (its row in
 * the thread shows it). Its approval lets the next card show at once, as no board write follows it.
 */
export const cardQueue = (emit: (event: ApprovalRequested | { readonly kind: "approvalResolved"; readonly requestId: string; readonly outcome: "approved" | "cancelled" | "closed"; readonly kept: number }) => void) => {
  type Entry = {
    readonly answer: (a: CardAnswer) => void
    event: ApprovalRequested | null
    preparing: boolean
  } & (
    | {
      readonly kind: "board"
      readonly prepare: Prepare
      /** Read when the card is about to show: the approval mode then, not when the call came. */
      readonly auto: () => boolean
    }
    | { readonly kind: "external"; readonly card: ExternalCard; readonly signal: AbortSignal; readonly auto: () => boolean }
  )
  const waiting: Entry[] = []
  /** An approved write is running: the next card waits to read the board after it. */
  let writing = false
  /** Prepares the front entry, then shows its card, or refuses it and moves on. */
  const showFront = async (): Promise<void> => {
    const entry = waiting[0]
    if (entry === undefined || entry.preparing || writing) return
    entry.preparing = true
    if (entry.kind === "external") {
      // A turn's end closes its calls one by one: the ones behind the first come here with their signal aborted.
      if (entry.signal.aborted) return settle(entry, { outcome: "closed" })
      if (entry.auto()) return settle(entry, { outcome: "approved", kept: [] })
      entry.event = { kind: "approvalRequested", requestId: crypto.randomUUID(), ...entry.card, verb: "Run", rows: [] }
      return emit(entry.event)
    }
    const prepared = await entry.prepare().catch(() => ({ deny: "Can't reach the Cello board." }))
    // Closed while it was being read.
    if (waiting[0] !== entry) return
    if ("deny" in prepared) return settle(entry, { outcome: "refused", message: prepared.deny })
    const auto = entry.auto()
    const event: BoardApproval = { kind: "approvalRequested", requestId: crypto.randomUUID(), ...prepared.card, ...(auto ? { auto: true } : {}) }
    entry.event = event
    emit(event)
    if (auto) settle(entry, { outcome: "approved", kept: event.rows.map((r) => r.index) })
  }
  const settle = (entry: Entry, answer: CardAnswer) => {
    const at = waiting.indexOf(entry)
    if (at === -1) return
    waiting.splice(at, 1)
    if (entry.event !== null && answer.outcome !== "refused") {
      emit({ kind: "approvalResolved", requestId: entry.event.requestId, outcome: answer.outcome, kept: answer.outcome === "approved" ? answer.kept.length : 0 })
    }
    if (answer.outcome === "approved" && entry.kind === "board") writing = true
    entry.answer(answer)
    if (at === 0) void showFront()
  }
  const enqueue = (signal: AbortSignal, make: (answer: (a: CardAnswer) => void) => Entry): Promise<CardAnswer> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve({ outcome: "closed" })
        return
      }
      const entry = make(resolve)
      waiting.push(entry)
      signal.addEventListener("abort", () => settle(entry, { outcome: "closed" }), { once: true })
      void showFront()
    })
  return {
    ask: (prepare: Prepare, signal: AbortSignal, auto: () => boolean = () => false): Promise<CardAnswer> =>
      enqueue(signal, (answer) => ({ kind: "board", prepare, auto, answer, event: null, preparing: false })),
    /** A call to one of the user's servers: its card waits for a decision, unless `auto` (Full access) says otherwise by its turn. */
    askExternal: (card: ExternalCard, signal: AbortSignal, auto: () => boolean = () => false): Promise<CardAnswer> =>
      enqueue(signal, (answer) => ({ kind: "external", card, signal, auto, answer, event: null, preparing: false })),
    /** The open card's answer: approve with the checked rows (all when left out; none is a cancel), or cancel. */
    decide: (requestId: string, allow: boolean, items: ReadonlyArray<number> | undefined) => {
      const front = waiting[0]
      if (front?.event?.requestId !== requestId) return
      if (front.kind === "external") return settle(front, allow ? { outcome: "approved", kept: [] } : { outcome: "cancelled" })
      const rows = front.event.rows.map((r) => r.index)
      const kept = items === undefined ? rows : rows.filter((i) => items.includes(i))
      settle(front, allow && kept.length > 0 ? { outcome: "approved", kept } : { outcome: "cancelled" })
    },
    /** The approved write finished, or won't run (the turn ended): the next card can be read. */
    written: () => {
      writing = false
      void showFront()
    },
    /** Every card, open or waiting, closes: Stop, another thread, the query ending. */
    closeAll: () => {
      // The waiting ones first, so closing the open one shows no next card.
      while (waiting.length) settle(waiting.at(-1)!, { outcome: "closed" })
      writing = false
    },
  }
}
