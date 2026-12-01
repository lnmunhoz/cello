// Groups consecutive read tool calls into one foldable row for the chat stream (CEL-153).
import type { ChatItem } from "@cello/domain/chat"
import { plural } from "@cello/domain/words"

export type ToolItem = Extract<ChatItem, { kind: "tool" }>

const READ_TOOLS = new Set(["task_list", "task_get", "search", "activity_list", "doc_get"])

export type ChatBlock =
  | { readonly kind: "user"; readonly key: string; readonly text: string }
  | { readonly kind: "assistant"; readonly key: string; readonly id: string; readonly text: string }
  | { readonly kind: "reads"; readonly key: string; readonly tools: ReadonlyArray<ToolItem> }

/** Turns flat ChatItems into render blocks: consecutive read lookups fold into one row. */
export const groupItems = (items: ReadonlyArray<ChatItem>): ReadonlyArray<ChatBlock> => {
  const blocks: ChatBlock[] = []
  let pendingReads: ToolItem[] | null = null

  const flushReads = () => {
    if (pendingReads && pendingReads.length > 0) {
      blocks.push({ kind: "reads", key: `reads-${pendingReads[0]!.toolUseId}`, tools: pendingReads })
    }
    pendingReads = null
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (item.kind === "tool") {
      if (READ_TOOLS.has(item.tool)) {
        if (!pendingReads) pendingReads = []
        pendingReads.push(item)
      }
      // TODO(slice 5): render write tool rows when write tools ship.
      continue
    }
    if (item.kind === "card") {
      // TODO(slice 5): render decided approval card rows when write tools ship.
      continue
    }
    flushReads()
    if (item.kind === "user") {
      blocks.push({ kind: "user", key: `user-${i}`, text: item.text })
    } else {
      blocks.push({ kind: "assistant", key: `assistant-${item.id || i}-${i}`, id: item.id, text: item.text })
    }
  }
  flushReads()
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
