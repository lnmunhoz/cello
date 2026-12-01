// Which tool calls Cello chat lets run, and the approvals for writes (CEL-153). canUseTool sees only the calls
// claude's own permission check leaves undecided: a deny rule ends a call first, and an allow rule in settings chat
// can't switch off (managed policy) could skip it. Chat sets no allowedTools and marks its MCP tools `always_ask`,
// and loads no other tools (ChatAgent checks the init message), so in practice each cello call lands here. Reads
// run; every write shows a card. Trust is keyed on the server's `source`, never on the name: only an in-process
// server this process registered says "sdk". No `mcpServer` at all means a claude older than the floor.
//
// A write handler runs only what was approved: canUseTool records each approval by its tool call, and the handler
// claims it once. That holds even if a later SDK, or an allow rule, ran a handler without asking canUseTool.
import { type ApprovalRequested, READ_TOOLS, WRITE_TOOLS } from "@cello/domain/chat"

export type WriteTool = (typeof WRITE_TOOLS)[number]

/** The name claude calls a tool of the `cello` server by. */
export const mcpName = (tool: string): string => `mcp__cello__${tool}`

export type Decision =
  | { readonly behavior: "allow" }
  | { readonly behavior: "deny"; readonly message: string }
  | { readonly behavior: "card"; readonly tool: WriteTool }

export const toolPolicy = (toolName: string, mcpServer: { readonly name: string; readonly source: string } | undefined): Decision => {
  if (mcpServer?.source !== "sdk" || mcpServer.name !== "cello") return { behavior: "deny", message: "Only Cello's board tools are available." }
  if (READ_TOOLS.some((tool) => mcpName(tool) === toolName)) return { behavior: "allow" }
  const write = WRITE_TOOLS.find((tool) => mcpName(tool) === toolName)
  return write === undefined ? { behavior: "deny", message: "That tool isn't available." } : { behavior: "card", tool: write }
}

export const CANCELLED = "Cancelled by Lucas; ask how to narrow it."
export const CLOSED = "The card closed before Lucas decided (chat stopped or moved on). Ask again if it's still wanted."
export const NOT_APPROVED = "This change wasn't approved."

/** What was approved for one tool call: the input as approved, its command ids' base and the versions the card showed. */
export interface Approval {
  readonly tool: WriteTool
  readonly input: unknown
  readonly baseId: string
  readonly versions: Readonly<Record<string, number>>
  /** The rows Lucas unchecked (their keys, or a new task's title): the result tells the model not to retry them. */
  readonly unchecked: ReadonlyArray<string>
}

/** JSON with every object's keys sorted: the same input in any key order reads the same. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)

/**
 * Approvals by tool call. `claim` takes the one recorded for `toolUseId` (the handler's `_meta`), else, with no id,
 * the oldest unclaimed one for this tool with equal input; either way only once, and only for that tool and input.
 */
export const approvalBook = () => {
  const records = new Map<string, Approval & { claimed: boolean }>()
  return {
    record: (toolUseId: string, approval: Approval) => void records.set(toolUseId, { ...approval, claimed: false }),
    claim: (tool: WriteTool, toolUseId: string | null, input: unknown): Approval | null => {
      const wanted = canonical(input)
      const fits = (r: Approval & { claimed: boolean }) => !r.claimed && r.tool === tool && canonical(r.input) === wanted
      const record = toolUseId === null ? [...records.values()].find(fits) : records.get(toolUseId)
      if (record === undefined || !fits(record)) return null
      record.claimed = true
      return record
    },
  }
}

export type CardAnswer = { readonly outcome: "approved"; readonly kept: ReadonlyArray<number> } | { readonly outcome: "cancelled" | "closed" }

type Card = Omit<ApprovalRequested, "kind" | "requestId">

/**
 * Cards, one open at a time: calls that arrive together wait their turn, and the next is shown when one is decided.
 * `emit` gets each card as it opens and each outcome; a card closed before it was shown leaves no trace.
 */
export const cardQueue = (emit: (event: ApprovalRequested | { readonly kind: "approvalResolved"; readonly requestId: string; readonly outcome: CardAnswer["outcome"]; readonly kept: number }) => void) => {
  const waiting: Array<{ readonly event: ApprovalRequested; readonly answer: (a: CardAnswer) => void }> = []
  const settle = (requestId: string, answer: CardAnswer) => {
    const at = waiting.findIndex((w) => w.event.requestId === requestId)
    if (at === -1) return
    const [entry] = waiting.splice(at, 1)
    if (at === 0) {
      emit({ kind: "approvalResolved", requestId, outcome: answer.outcome, kept: answer.outcome === "approved" ? answer.kept.length : 0 })
      if (waiting[0]) emit(waiting[0].event)
    }
    entry!.answer(answer)
  }
  return {
    ask: (card: Card, signal: AbortSignal): Promise<CardAnswer> =>
      new Promise((resolve) => {
        const event: ApprovalRequested = { kind: "approvalRequested", requestId: crypto.randomUUID(), ...card }
        if (signal.aborted) return resolve({ outcome: "closed" })
        waiting.push({ event, answer: resolve })
        signal.addEventListener("abort", () => settle(event.requestId, { outcome: "closed" }), { once: true })
        if (waiting.length === 1) emit(event)
      }),
    /** The open card's answer: approve with the checked rows (all when left out; none is a cancel), or cancel. */
    decide: (requestId: string, allow: boolean, items: ReadonlyArray<number> | undefined) => {
      const open = waiting[0]?.event
      if (open?.requestId !== requestId) return
      const rows = open.rows.map((r) => r.index)
      const kept = items === undefined ? rows : rows.filter((i) => items.includes(i))
      settle(requestId, allow && kept.length > 0 ? { outcome: "approved", kept } : { outcome: "cancelled" })
    },
    /** Every card, open or waiting, closes: Stop, another thread, the query ending. */
    closeAll: () => {
      // The waiting ones first, so closing the open one shows no next card.
      while (waiting.length) settle(waiting.at(-1)!.event.requestId, { outcome: "closed" })
    },
  }
}
