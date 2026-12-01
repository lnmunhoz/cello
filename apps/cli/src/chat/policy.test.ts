import { describe, expect, it } from "vitest"
import { approvalBook, type CardAnswer, cardQueue, toolPolicy } from "./policy.ts"

describe("toolPolicy", () => {
  const cello = { name: "cello", source: "sdk" }

  it("runs Cello's reads", () => {
    expect(toolPolicy("mcp__cello__task_list", cello)).toEqual({ behavior: "allow" })
  })

  it("asks with a card for every write", () => {
    for (const tool of ["task_create", "task_change", "task_comment", "task_archive"]) {
      expect(toolPolicy(`mcp__cello__${tool}`, cello)).toEqual({ behavior: "card", tool })
    }
  })

  it("denies a tool from a server that isn't this process's own, whatever it is called", () => {
    expect(toolPolicy("mcp__cello__task_list", { name: "cello", source: "user" })).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__cello__task_archive", { name: "cello", source: "user" })).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__evil__x", { name: "evil", source: "plugin" })).toMatchObject({ behavior: "deny" })
  })

  it("denies a call with no server at all: built-in tools, or a claude older than the floor", () => {
    expect(toolPolicy("Bash", undefined)).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__cello__task_list", undefined)).toMatchObject({ behavior: "deny" })
  })

  it("denies a cello tool it doesn't know", () => {
    expect(toolPolicy("mcp__cello__task_delete", cello)).toEqual({ behavior: "deny", message: "That tool isn't available." })
  })
})

describe("approvalBook", () => {
  const approval = { tool: "task_archive" as const, input: { keys: ["CEL-1"] }, baseId: "chat:s:tu1", versions: {}, unchecked: [] }

  it("with no record, the handler is refused", () => {
    expect(approvalBook().claim("task_archive", "tu1", { keys: ["CEL-1"] })).toBeNull()
    expect(approvalBook().claim("task_archive", null, { keys: ["CEL-1"] })).toBeNull()
  })

  it("claims by the tool call's id, once", () => {
    const book = approvalBook()
    book.record("tu1", approval)
    expect(book.claim("task_archive", "tu1", { keys: ["CEL-1"] })).toMatchObject({ baseId: "chat:s:tu1" })
    expect(book.claim("task_archive", "tu1", { keys: ["CEL-1"] })).toBeNull()
  })

  it("refuses a claim by id for another tool or other input", () => {
    const book = approvalBook()
    book.record("tu1", approval)
    expect(book.claim("task_comment", "tu1", { keys: ["CEL-1"] })).toBeNull()
    expect(book.claim("task_archive", "tu1", { keys: ["CEL-1", "CEL-2"] })).toBeNull()
    expect(book.claim("task_archive", "tu2", { keys: ["CEL-1"] })).toBeNull()
  })

  it("without the id, claims the oldest unclaimed record of that tool with equal input, in any key order", () => {
    const book = approvalBook()
    const change = { tool: "task_change" as const, versions: {}, unchecked: [] }
    book.record("tu1", { ...change, input: { items: [{ key: "CEL-1", column: "Todo" }] }, baseId: "b1" })
    book.record("tu2", { ...change, input: { items: [{ key: "CEL-1", column: "Todo" }] }, baseId: "b2" })
    expect(book.claim("task_change", null, { items: [{ column: "Todo", key: "CEL-1" }] })).toMatchObject({ baseId: "b1" })
    expect(book.claim("task_change", null, { items: [{ key: "CEL-1", column: "Todo" }] })).toMatchObject({ baseId: "b2" })
    expect(book.claim("task_change", null, { items: [{ key: "CEL-1", column: "Todo" }] })).toBeNull()
  })
})

describe("cardQueue", () => {
  const card = (title: string) => ({ toolUseId: title, title, verb: "Move", rows: [0, 1, 2].map((index) => ({ index, key: `CEL-${index + 1}`, title: "T", changes: [] })) })
  const setup = () => {
    const events: Array<{ kind: string; requestId: string; title?: string; outcome?: string; kept?: number }> = []
    const queue = cardQueue((e) => events.push(e as never))
    return { events, queue, open: () => events.filter((e) => e.kind === "approvalRequested").at(-1)! }
  }

  it("shows one card at a time; the next opens when the first is decided", async () => {
    const { events, queue, open } = setup()
    const first = queue.ask(card("one"), new AbortController().signal)
    const second = queue.ask(card("two"), new AbortController().signal)
    expect(events.map((e) => e.title ?? e.kind)).toEqual(["one"])
    queue.decide(open().requestId, true, [0, 2])
    expect(await first).toEqual({ outcome: "approved", kept: [0, 2] })
    expect(events.map((e) => e.title ?? `${e.kind}:${e.outcome}:${e.kept}`)).toEqual(["one", "approvalResolved:approved:2", "two"])
    queue.decide(open().requestId, false, undefined)
    expect(await second).toEqual({ outcome: "cancelled" })
  })

  it("approve with every row unchecked is a cancel; with none named, all rows stay", async () => {
    const { queue, open } = setup()
    const first = queue.ask(card("one"), new AbortController().signal)
    queue.decide(open().requestId, true, [])
    expect(await first).toEqual({ outcome: "cancelled" })
    const second = queue.ask(card("two"), new AbortController().signal)
    queue.decide(open().requestId, true, undefined)
    expect(await second).toEqual({ outcome: "approved", kept: [0, 1, 2] })
  })

  it("a decision for another card is ignored", async () => {
    const { events, queue } = setup()
    void queue.ask(card("one"), new AbortController().signal)
    queue.decide("nope", true, undefined)
    expect(events).toHaveLength(1)
  })

  it("an abort closes its card; a waiting one closes without ever showing", async () => {
    const { events, queue } = setup()
    const open = new AbortController()
    const waiting = new AbortController()
    const answers: CardAnswer[] = []
    const first = queue.ask(card("one"), open.signal).then((a) => answers.push(a))
    const second = queue.ask(card("two"), waiting.signal).then((a) => answers.push(a))
    waiting.abort()
    await second
    expect(events.map((e) => e.title ?? e.kind)).toEqual(["one"])
    open.abort()
    await first
    expect(answers).toEqual([{ outcome: "closed" }, { outcome: "closed" }])
    expect(events.at(-1)).toMatchObject({ kind: "approvalResolved", outcome: "closed", kept: 0 })
  })

  it("closeAll closes the open card and every waiting one, showing none of them", async () => {
    const { events, queue } = setup()
    const answers = Promise.all([queue.ask(card("one"), new AbortController().signal), queue.ask(card("two"), new AbortController().signal)])
    queue.closeAll()
    expect(await answers).toEqual([{ outcome: "closed" }, { outcome: "closed" }])
    expect(events.map((e) => e.title ?? `${e.kind}:${e.outcome}`)).toEqual(["one", "approvalResolved:closed"])
  })
})
