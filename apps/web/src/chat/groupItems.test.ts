import { CARD_CANCELLED, CARD_CLOSED, type ChatItem, EXTERNAL_DENIED, type ItemResult, NOT_APPROVED } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { externalOutcome, groupItems, readsSummary } from "./groupItems.ts"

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
  it("gives each call to the user's MCP servers its own row, never folded or paired with a card, and drops its card line (CEL-241)", () => {
    const external = (toolUseId: string, name: string, ok: boolean | null) => ({ ...tool(toolUseId, name, "{}", ok), server: "proxy" })
    const items: ChatItem[] = [
      tool("t1", "task_list", "Looked at 2 tasks"),
      external("e1", "call_tool_read", true),
      external("e2", "task_change", false),
      { kind: "card", title: "proxy · task_change", outcome: "cancelled", external: true },
      tool("t2", "task_change", "Moving", true, movedResult),
      { kind: "card", title: "Move CEL-2 to Todo", outcome: "approved" },
      external("e3", "call_tool_write", null),
    ]
    expect(groupItems(items, "e3").map((b) => [b.kind, b.key])).toEqual([
      ["reads", "reads-t1"],
      ["external", "external-e1"],
      ["external", "external-e2"],
      ["card", "card-5"],
      ["write", "write-t2"],
    ])
    expect(groupItems(items).at(-1)).toMatchObject({ kind: "external", key: "external-e3" })
  })

  it("a call to one of the user's servers between two board writes leaves each write with its own card (CEL-241)", () => {
    const items: ChatItem[] = [
      tool("w1", "task_change", "Moving", true, movedResult),
      { ...tool("e1", "call_tool_write", "{}", true), server: "proxy" },
      tool("w2", "task_create", "Creating", true, movedResult),
      { kind: "card", title: "Move CEL-2", outcome: "approved" },
      { kind: "card", title: "proxy · call_tool_write", outcome: "approved", external: true },
      { kind: "card", title: "Create a task", outcome: "approved" },
    ]
    expect(groupItems(items).map((b) => [b.kind, b.key])).toEqual([
      ["external", "external-e1"],
      ["card", "card-3"],
      ["write", "write-w1"],
      ["card", "card-5"],
      ["write", "write-w2"],
    ])
  })

  it("an MCP call's row says how it ended: a denial or a closed card in a word, a failure in the server's words (CEL-241)", () => {
    const external = (ok: boolean | null, summary: string) => ({ ...tool("e1", "call_tool_write", summary, ok), server: "proxy" })
    expect(externalOutcome(external(null, "{}"))).toEqual({ state: "running", text: "{}" })
    expect(externalOutcome(external(true, "{}"))).toEqual({ state: "done", text: "{}" })
    expect(externalOutcome(external(false, EXTERNAL_DENIED))).toEqual({ state: "denied", text: "Denied" })
    expect(externalOutcome(external(false, CARD_CLOSED))).toEqual({ state: "denied", text: "Closed" })
    expect(externalOutcome(external(false, "GET api.example.com failed"))).toEqual({ state: "failed", text: "GET api.example.com failed" })
  })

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
      { kind: "user", key: "user-0", text: "what's stuck?", files: [] },
      { kind: "reads", key: "reads-t1", tools: [items[1], items[2]] },
      { kind: "assistant", key: "assistant-m1-3", id: "m1", text: "Here is what I found." },
      { kind: "card", key: "card-4", title: "Move 2 tasks", outcome: "approved", auto: false },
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

  it("marks a card the auto mode applied, and pairs it with its write like an approved one", () => {
    const items: ChatItem[] = [
      tool("w1", "task_change", "Moved CEL-2 to Todo", null),
      { kind: "card", title: "Move CEL-2 to Todo", outcome: "approved", auto: true },
      { kind: "card", title: "Move CEL-3 to Todo", outcome: "approved" },
    ]
    const blocks = groupItems(items)
    expect(blocks.map((b) => b.kind)).toEqual(["card", "write", "card"])
    expect(blocks[0]).toMatchObject({ kind: "card", auto: true })
    expect(blocks[2]).toMatchObject({ kind: "card", auto: false })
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

  it("keeps each write after its own card when one turn writes twice", () => {
    const items: ChatItem[] = [
      { kind: "user", text: "move CEL-2, then comment on CEL-3" },
      tool("wA", "task_change", "Moved CEL-2 to Todo", true, movedResult),
      { kind: "card", title: "Move CEL-2 to Todo", outcome: "approved" },
      tool("wB", "task_comment", "Commented on CEL-3", true, null),
      { kind: "card", title: "Comment on CEL-3", outcome: "approved" },
    ]
    expect(groupItems(items).map((b) => b.key)).toEqual(["user-0", "card-2", "write-wA", "card-4", "write-wB"])
  })

  it("pairs two writes started together with their cards in order", () => {
    const items: ChatItem[] = [
      tool("wA", "task_change", "Moved CEL-2 to Todo", true, movedResult),
      tool("wB", "task_archive", CARD_CANCELLED, false, null),
      { kind: "card", title: "Move CEL-2 to Todo", outcome: "approved" },
      { kind: "card", title: "Archive CEL-4", outcome: "cancelled" },
    ]
    expect(groupItems(items).map((b) => b.key)).toEqual(["card-2", "write-wA", "card-3"])
  })

  it("hides only the write waiting on the open card; another write still shows as applying", () => {
    const applying = tool("wA", "task_change", "Moving 2 tasks", null, null)
    const waiting = tool("wB", "task_comment", "Commenting on CEL-3", null, null)
    const items: ChatItem[] = [applying, { kind: "card", title: "Move 2 tasks", outcome: "approved" }, waiting]
    expect(groupItems(items, "wB").map((b) => b.key)).toEqual(["card-1", "write-wA"])
    expect(groupItems(items, null).map((b) => b.key)).toEqual(["card-1", "write-wA", "write-wB"])
  })

  it("hides the denials, which the card's own line shows", () => {
    for (const denial of [CARD_CANCELLED, CARD_CLOSED, NOT_APPROVED]) {
      const denied = tool("w1", "task_archive", denial, false, null)
      expect(groupItems([denied, { kind: "card", title: "Archive CEL-1", outcome: "cancelled" }])).toEqual([
        { kind: "card", key: "card-1", title: "Archive CEL-1", outcome: "cancelled", auto: false },
      ])
    }
  })

  it("shows every other failed write with no items: an error after approval, a write cut off by Stop, a reloaded thread", () => {
    const afterApproval = tool("w1", "task_change", "Can't reach the Cello board.", false, null)
    const stopped = tool("w2", "task_change", "Moving 2 tasks", false, null)
    const reloaded = tool("w3", "task_create", "Creating 3 tasks", false, null)
    expect(groupItems([afterApproval, { kind: "card", title: "Move 2 tasks", outcome: "approved" }]).map((b) => b.key)).toEqual([
      "card-1",
      "write-w1",
    ])
    expect(groupItems([stopped]).map((b) => b.key)).toEqual(["write-w2"])
    expect(groupItems([{ kind: "user", text: "file them" }, reloaded]).map((b) => b.key)).toEqual(["user-0", "write-w3"])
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
