import type { ChatItem, ItemResult } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { groupItems, readsSummary } from "./groupItems.ts"

const tool = (
  toolUseId: string,
  name: string,
  summary: string,
  ok: boolean | null = true,
  items: ItemResult | null = null,
): Extract<ChatItem, { kind: "tool" }> => ({
  kind: "tool",
  toolUseId,
  tool: name,
  summary,
  ok,
  items,
})

const movedResult: ItemResult = {
  done: [{ key: "CEL-2", title: "Toolbar", link: "cello://CEL-2", summary: "Moved CEL-2 to Todo" }],
  failed: null,
  notRun: [],
}

describe("groupItems: folds consecutive read lookups and keeps cards and write rows", () => {
  it("folds consecutive read tools into one reads group while keeping user, assistant, card and write items", () => {
    const items: ChatItem[] = [
      { kind: "user", text: "what's stuck?" },
      tool("t1", "task_list", "Looked at 12 tasks in THAI"),
      tool("t2", "search", '2 results for "search"'),
      { kind: "assistant", id: "m1", text: "Here is what I found." },
      { kind: "card", title: "Move 2 tasks", outcome: "approved" },
      tool("w1", "task_change", "Moved CEL-2 to Todo", true, movedResult),
    ]
    const blocks = groupItems(items)
    expect(blocks).toEqual([
      { kind: "user", key: "user-0", text: "what's stuck?" },
      { kind: "reads", key: "reads-t1", tools: [items[1], items[2]] },
      { kind: "assistant", key: "assistant-m1-3", id: "m1", text: "Here is what I found." },
      { kind: "card", key: "card-4", title: "Move 2 tasks", outcome: "approved" },
      { kind: "write", key: "write-w1", tool: items[5] },
    ])
  })

  it("places a decided card before its preceding write tool when toolStarted arrived before approvalResolved", () => {
    const items: ChatItem[] = [
      { kind: "user", text: "move it" },
      tool("w1", "task_change", "Moved CEL-2 to Todo", true, movedResult),
      { kind: "card", title: "Move CEL-2 to Todo", outcome: "approved" },
      { kind: "assistant", id: "m1", text: "Done." },
    ]
    expect(groupItems(items).map((b) => b.kind)).toEqual(["user", "card", "write", "assistant"])
  })

  it("preserves already-interleaved card and write pairs in order", () => {
    const items: ChatItem[] = [
      { kind: "card", title: "Move CEL-1", outcome: "approved" },
      tool("w1", "task_change", "Moved CEL-1 to Todo", true, movedResult),
      { kind: "card", title: "Archive CEL-2", outcome: "cancelled" },
      { kind: "card", title: "Comment on CEL-3", outcome: "approved" },
      tool("w2", "task_comment", "Commented on CEL-3", true, {
        done: [{ key: "CEL-3", title: "Footer", link: "cello://CEL-3", summary: "Commented on CEL-3" }],
        failed: null,
        notRun: [],
      }),
    ]
    expect(groupItems(items).map((b) => b.key)).toEqual(["card-0", "write-w1", "card-2", "card-3", "write-w2"])
  })

  it("hides pending write tools while an approval card is open, and omits denied writes with no ItemResult", () => {
    const pendingWrite = tool("w1", "task_change", "Changing 2 tasks", null, null)
    const deniedWrite = tool("w2", "task_archive", "Cancelled by Lucas; ask how to narrow it.", false, null)

    expect(groupItems([pendingWrite], true)).toEqual([])
    expect(groupItems([pendingWrite], false)).toEqual([{ kind: "write", key: "write-w1", tool: pendingWrite }])
    expect(groupItems([deniedWrite, { kind: "card", title: "Archive CEL-1", outcome: "cancelled" }], false)).toEqual([
      { kind: "card", key: "card-1", title: "Archive CEL-1", outcome: "cancelled" },
    ])
  })

  it("renders a partly failed batch write row with items even when ok is false", () => {
    const partial: ItemResult = {
      done: [{ key: "CEL-1", title: "Sidebar", link: "cello://CEL-1", summary: "Moved CEL-1 to Todo" }],
      failed: { key: "CEL-2", message: "CEL-2 was changed by Codex since you read it; read it again." },
      notRun: ["CEL-3"],
    }
    const write = tool("w1", "task_change", "1 of 3 tasks done", false, partial)
    expect(groupItems([write])).toEqual([{ kind: "write", key: "write-w1", tool: write }])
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
