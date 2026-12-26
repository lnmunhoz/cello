// Groups chat items into render blocks for the stream (CEL-153): consecutive read lookups fold
// into one row, each decided approval card comes before its own write, and denials and the write
// waiting on the open card stay out. A call to one of the user's MCP servers (CEL-241) is a row of its own, and its
// card's outcome shows on that row, not as a card line.
import { CARD_CLOSED, type ChatFileInfo, type ChatItem, EXTERNAL_DENIED, isReadTool, isWriteDenial } from "@cello/domain/chat"
import { plural } from "@cello/domain/words"

export type ToolItem = Extract<ChatItem, { kind: "tool" }>
export type CardItem = Extract<ChatItem, { kind: "card" }>

export type ChatBlock =
  | { readonly kind: "user"; readonly key: string; readonly text: string; readonly files: ReadonlyArray<ChatFileInfo> }
  | { readonly kind: "assistant"; readonly key: string; readonly id: string; readonly text: string }
  | { readonly kind: "reads"; readonly key: string; readonly tools: ReadonlyArray<ToolItem> }
  | {
      readonly kind: "card"
      readonly key: string
      readonly title: string
      readonly outcome: CardItem["outcome"]
      /** Applied by the approval mode `auto` or `full`, with no card to decide. */
      readonly auto: boolean
    }
  | { readonly kind: "write"; readonly key: string; readonly tool: ToolItem }
  | { readonly kind: "external"; readonly key: string; readonly tool: ToolItem }

/** A denial is the card's to show; the write waiting on the open card shows once it's decided. Every other write shows. */
const shouldShowWrite = (item: ToolItem, openToolUseId: string | null): boolean => {
  if (item.items !== null) return true
  if (item.ok === null) return item.toolUseId !== openToolUseId
  return item.ok || !isWriteDenial(item.summary)
}

/**
 * Turns flat ChatItems into render blocks. Consecutive read lookups fold into one row. A card's item lands after
 * its write's (the write starts, then its card is decided), so each card takes the oldest write still waiting for
 * one and shows it right after itself; a card with none waiting takes the next write. `openToolUseId`: the open
 * card's write, hidden until it's decided.
 */
export const groupItems = (items: ReadonlyArray<ChatItem>, openToolUseId: string | null = null): ReadonlyArray<ChatBlock> => {
  const blocks: ChatBlock[] = []
  let pendingReads: ToolItem[] | null = null
  // Every write not yet given to a card, hidden ones too, so each card takes its own.
  let pendingWrites: ToolItem[] = []
  let cardWaiting = false

  const pushWrite = (tool: ToolItem) => {
    if (shouldShowWrite(tool, openToolUseId)) blocks.push({ kind: "write", key: `write-${tool.toolUseId}`, tool })
  }

  const flushReads = () => {
    if (pendingReads && pendingReads.length > 0) {
      blocks.push({ kind: "reads", key: `reads-${pendingReads[0]!.toolUseId}`, tools: pendingReads })
    }
    pendingReads = null
  }

  const flushWrites = () => {
    for (const tool of pendingWrites) pushWrite(tool)
    pendingWrites = []
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (item.kind === "card" && item.external === true) continue
    if (item.kind === "tool" && item.server !== undefined) {
      // Its card is its own: the board writes around it keep waiting for theirs.
      flushReads()
      // Hidden while its card is open, like a board write.
      if (item.toolUseId !== openToolUseId || item.ok !== null) blocks.push({ kind: "external", key: `external-${item.toolUseId}`, tool: item })
      continue
    }
    if (item.kind === "tool") {
      if (isReadTool(item.tool)) {
        flushWrites()
        cardWaiting = false
        if (!pendingReads) pendingReads = []
        pendingReads.push(item)
      } else {
        flushReads()
        if (cardWaiting) {
          pushWrite(item)
          cardWaiting = false
        } else {
          pendingWrites.push(item)
        }
      }
      continue
    }
    if (item.kind === "card") {
      flushReads()
      blocks.push({ kind: "card", key: `card-${i}`, title: item.title, outcome: item.outcome, auto: item.auto === true })
      const own = pendingWrites.shift()
      if (own) pushWrite(own)
      cardWaiting = own === undefined
      continue
    }
    flushReads()
    flushWrites()
    cardWaiting = false
    if (item.kind === "user") {
      blocks.push({ kind: "user", key: `user-${i}`, text: item.text, files: item.files ?? [] })
    } else {
      blocks.push({ kind: "assistant", key: `assistant-${item.id || i}-${i}`, id: item.id, text: item.text })
    }
  }
  flushReads()
  flushWrites()
  return blocks
}

export interface ExternalOutcome {
  readonly state: "running" | "done" | "denied" | "failed"
  readonly text: string
}

/**
 * How a call to one of the user's servers ended, as its row says it (CEL-241): a denial or a card closed in a word,
 * as the model's own sentence for them isn't for Lucas; a failure in the server's words.
 */
export const externalOutcome = (tool: ToolItem): ExternalOutcome => {
  if (tool.ok === null) return { state: "running", text: tool.summary }
  if (tool.ok) return { state: "done", text: tool.summary }
  if (tool.summary === EXTERNAL_DENIED) return { state: "denied", text: "Denied" }
  if (tool.summary === CARD_CLOSED) return { state: "denied", text: "Closed" }
  return { state: "failed", text: tool.summary }
}

/** Concise one-line label for a folded group of read tool calls, e.g. "Looked at 12 tasks, 1 search". */
export const readsSummary = (tools: ReadonlyArray<ToolItem>): string => {
  const running = [...tools].reverse().find((t) => t.ok === null)
  if (running) {
    const text = running.summary.trim() || "Looking at the board"
    return text.endsWith("…") || text.endsWith("...") ? text : `${text}…`
  }

  let tasks = 0
  let uncountedLists = 0
  let searches = 0
  let docs = 0
  let activities = 0

  for (const t of tools) {
    switch (t.tool) {
      case "task_list": {
        const match = /Looked at (\d+) tasks?/i.exec(t.summary)
        if (match) tasks += Number(match[1])
        else uncountedLists += 1
        break
      }
      case "task_get":
        tasks += 1
        break
      case "search":
      case "cello_search":
        searches += 1
        break
      case "doc_get":
      case "doc_list":
        docs += 1
        break
      case "activity_list":
        activities += 1
        break
    }
  }

  const parts: string[] = []
  if (tasks > 0) parts.push(plural(tasks, "task"))
  if (searches > 0) parts.push(plural(searches, "search", "searches"))
  if (docs > 0) parts.push(plural(docs, "doc"))
  if (activities > 0) parts.push(activities === 1 ? "activity" : `${activities} activity checks`)

  if (tasks > 0) return `Looked at ${parts.join(", ")}`
  if (parts.length > 0) {
    if (parts.length === 1 && docs > 0) return `Read ${parts[0]}`
    if (parts.length === 1 && activities > 0) return `Read ${parts[0]}`
    return parts.join(", ")
  }
  if (uncountedLists > 0) return "Listed tasks"
  return `Looked at ${plural(tools.length, "item")}`
}
