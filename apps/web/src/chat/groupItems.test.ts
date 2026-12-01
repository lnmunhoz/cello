import type { ChatItem } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { groupItems, readsSummary } from "./groupItems.ts"

const tool = (toolUseId: string, name: string, summary: string, ok: boolean | null = true): Extract<ChatItem, { kind: "tool" }> => ({
  kind: "tool",
  toolUseId,
  tool: name,
  summary,
  ok,
  items: null,
})

describe("groupItems: folds consecutive read lookups and omits slice-5 items", () => {
  it("folds consecutive read tools into one reads group while keeping user and assistant items separate", () => {
    const items: ChatItem[] = [
      { kind: "user", text: "what's stuck?" },
      tool("t1", "task_list", "Looked at 12 tasks in THAI"),
      tool("t2", "search", '2 results for "search"'),
      { kind: "assistant", id: "m1", text: "Here is what I found." },
      { kind: "card", title: "Move 2 tasks", outcome: "approved" },
    ]
    const blocks = groupItems(items)
    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toEqual({ kind: "user", key: "user-0", text: "what's stuck?" })
    expect(blocks[1]).toEqual({ kind: "reads", key: "reads-t1", tools: [items[1], items[2]] })
    expect(blocks[2]).toEqual({ kind: "assistant", key: "assistant-m1-3", id: "m1", text: "Here is what I found." })
  })
})

describe("readsSummary: concise one-line summary of folded lookups", () => {
  it("combines task counts and searches like the comp", () => {
    expect(
      readsSummary([
        tool("t1", "task_list", "Looked at 12 tasks in THAI"),
        tool("t2", "search", '2 results for "romanized"'),
      ]),
    ).toBe("Looked at 12 tasks, 1 search")
  })

  it("sums tasks across task_list and task_get", () => {
    expect(
      readsSummary([
        tool("t1", "task_list", "Looked at 3 tasks in CEL"),
        tool("t2", "task_get", "Read CEL-12"),
      ]),
    ).toBe("Looked at 4 tasks")
  })

  it("handles single tool kinds cleanly", () => {
    expect(readsSummary([tool("t1", "search", '1 result for "auth"')])).toBe("1 search")
    expect(readsSummary([tool("t1", "search", '1 result for "a"'), tool("t2", "search", '0 results for "b"')])).toBe("2 searches")
    expect(readsSummary([tool("t1", "doc_get", "Read Architecture")])).toBe("Read 1 doc")
    expect(readsSummary([tool("t1", "activity_list", "Read 5 activity items in CEL")])).toBe("Read activity")
    expect(readsSummary([tool("t1", "task_list", "Listing tasks")])).toBe("Listed tasks")
  })

  it("shows live progress while a tool is still running", () => {
    expect(readsSummary([tool("t1", "task_list", "Listing tasks in In Progress", null)])).toBe("Listing tasks in In Progress…")
  })
})
