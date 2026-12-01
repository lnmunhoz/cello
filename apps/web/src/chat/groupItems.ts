// Groups chat items into render blocks for the stream (CEL-153): consecutive read lookups fold
// into one row, decided approval cards precede their writes, and denied/waiting write stubs stay out.
import { type ChatItem, READ_TOOLS } from "@cello/domain/chat"
import { plural } from "@cello/domain/words"

export type ToolItem = Extract<ChatItem, { kind: "tool" }>
export type CardItem = Extract<ChatItem, { kind: "card" }>

const READS = new Set<string>(READ_TOOLS)

export type ChatBlock =
  | { readonly kind: "user"; readonly key: string; readonly text: string }
  | { readonly kind: "assistant"; readonly key: string; readonly id: string; readonly text: string }
  | { readonly kind: "reads"; readonly key: string; readonly tools: ReadonlyArray<ToolItem> }
  | { readonly kind: "card"; readonly key: string; readonly title: string; readonly outcome: CardItem["outcome"] }
  | { readonly kind: "write"; readonly key: string; readonly tool: ToolItem }

const shouldShowWrite = (item: ToolItem, hasOpenCard: boolean): boolean =>
  item.items !== null || item.ok === true || (item.ok === null && !hasOpenCard)

/**
 * Turns flat ChatItems into render blocks: consecutive read lookups fold into one row, decided
 * cards appear before any preceding write tools that started before approvalResolved, and
 * write stubs waiting on an open card or denied with no ItemResult stay hidden.
 */
export const groupItems = (items: ReadonlyArray<ChatItem>, hasOpenCard = false): ReadonlyArray<ChatBlock> => {
  const blocks: ChatBlock[] = []
  let pendingReads: ToolItem[] | null = null
  let pendingWrites: ToolItem[] = []
  let justEmittedCard = false

  const flushReads = () => {
    if (pendingReads && pendingReads.length > 0) {
      blocks.push({ kind: "reads", key: `reads-${pendingReads[0]!.toolUseId}`, tools: pendingReads })
    }
    pendingReads = null
  }

  const flushWrites = () => {
    for (const tool of pendingWrites) {
      blocks.push({ kind: "write", key: `write-${tool.toolUseId}`, tool })
    }
    pendingWrites = []
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (item.kind === "tool") {
      if (READS.has(item.tool)) {
        flushWrites()
        justEmittedCard = false
        if (!pendingReads) pendingReads = []
        pendingReads.push(item)
      } else {
        flushReads()
        if (!shouldShowWrite(item, hasOpenCard)) continue
        if (justEmittedCard) {
          blocks.push({ kind: "write", key: `write-${item.toolUseId}`, tool: item })
          justEmittedCard = false
        } else {
          pendingWrites.push(item)
        }
      }
      continue
    }
    if (item.kind === "card") {
      flushReads()
      blocks.push({ kind: "card", key: `card-${i}`, title: item.title, outcome: item.outcome })
      // If writes were already buffered ahead of this card (live ChatAgent order), keep deferring them until after cards.
      justEmittedCard = pendingWrites.length === 0
      continue
    }
    flushReads()
    flushWrites()
    justEmittedCard = false
    if (item.kind === "user") {
      blocks.push({ kind: "user", key: `user-${i}`, text: item.text })
    } else {
      blocks.push({ kind: "assistant", key: `assistant-${item.id || i}-${i}`, id: item.id, text: item.text })
    }
  }
  flushReads()
  flushWrites()
  return blocks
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
        searches += 1
        break
      case "doc_get":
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
