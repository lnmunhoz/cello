import { describe, expect, it } from "vitest"
import { TOOLS } from "@cello/mcp/tools"
import { approvalBook, appliesAtOnce, type CardAnswer, cardQueue, runsAtOnce, toolPolicy } from "./policy.ts"

describe("toolPolicy", () => {
  const cello = { name: "cello", source: "sdk" }

  it("runs Cello's reads", () => {
    expect(toolPolicy("mcp__cello__task_list", cello)).toEqual({ behavior: "allow" })
  })

  it("runs every MCP tool of kind read, and asks with a card for every write and destructive call", () => {
    for (const tool of TOOLS) {
      const decision = toolPolicy(`mcp__cello__${tool.name}`, cello)
      expect(decision).toEqual(tool.kind === "read" ? { behavior: "allow" } : { behavior: "card", tool })
    }
    expect(toolPolicy("mcp__cello__milestone_save", cello)).toMatchObject({ behavior: "card", tool: { kind: "write" } })
  })

  it("denies task_change and search, the names before CEL-244", () => {
    expect(toolPolicy("mcp__cello__task_change", cello)).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__cello__search", cello)).toMatchObject({ behavior: "deny" })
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

describe("appliesAtOnce: which calls skip the card, by the tool's kind", () => {
  it("in ask mode, none", () => {
    for (const kind of ["write", "destructive"] as const) expect(appliesAtOnce("ask", kind)).toBe(false)
  })

  it("in auto mode, a write; a destructive call (an archive) still asks", () => {
    expect(appliesAtOnce("auto", "write")).toBe(true)
    expect(appliesAtOnce("auto", "destructive")).toBe(false)
  })

  it("in full mode, every one (CEL-257)", () => {
    for (const kind of ["write", "destructive"] as const) expect(appliesAtOnce("full", kind)).toBe(true)
  })
})

describe("approvalBook", () => {
  const approval = { tool: "task_archive" as const, input: { keys: ["CEL-1"] }, baseId: "chat:s:tu1", unchecked: [] }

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

  it("clear forgets every approval: a handler after Stop or a thread switch is refused", () => {
    const book = approvalBook()
    book.record("tu1", approval)
    book.clear()
    expect(book.claim("task_archive", "tu1", { keys: ["CEL-1"] })).toBeNull()
  })

  it("without the id, claims the oldest unclaimed record of that tool with equal input, in any key order", () => {
    const book = approvalBook()
    const change = { tool: "task_change" as const, unchecked: [] }
    book.record("tu1", { ...change, input: { items: [{ key: "CEL-1", column: "Todo" }] }, baseId: "b1" })
    book.record("tu2", { ...change, input: { items: [{ key: "CEL-1", column: "Todo" }] }, baseId: "b2" })
    expect(book.claim("task_change", null, { items: [{ column: "Todo", key: "CEL-1" }] })).toMatchObject({ baseId: "b1" })
    expect(book.claim("task_change", null, { items: [{ key: "CEL-1", column: "Todo" }] })).toMatchObject({ baseId: "b2" })
    expect(book.claim("task_change", null, { items: [{ key: "CEL-1", column: "Todo" }] })).toBeNull()
  })
})

describe("cardQueue", () => {
  const card = (title: string) => ({ toolUseId: title, title, verb: "Move", rows: [0, 1, 2].map((index) => ({ index, key: `CEL-${index + 1}`, title: "T", changes: [] })) })
  /** A prepare that shows `title`'s card, noting each run. */
  const shows = (title: string, runs: string[] = []) => async () => {
    runs.push(title)
    return { card: card(title) }
  }
  const setup = () => {
    const events: Array<{ kind: string; requestId: string; title?: string; outcome?: string; kept?: number }> = []
    let waiters: Array<() => boolean> = []
    const queue = cardQueue((e) => {
      events.push(e)
      waiters = waiters.filter((done) => !done())
    })
    /** Settles once `n` events were emitted. */
    const reach = (n: number) =>
      new Promise<void>((resolve) => {
        const done = () => events.length >= n && (resolve(), true)
        if (!done()) waiters.push(done)
      })
    return { events, queue, reach, open: () => events.filter((e) => e.kind === "approvalRequested").at(-1)! }
  }
  const signal = () => new AbortController().signal

  it("shows one card at a time, each prepared only when it reaches the front; after an approval, the next once its write is done", async () => {
    const { events, queue, open, reach } = setup()
    const runs: string[] = []
    const first = queue.ask(shows("one", runs), signal())
    const second = queue.ask(shows("two", runs), signal())
    await reach(1)
    expect(events.map((e) => e.title ?? e.kind)).toEqual(["one"])
    expect(runs).toEqual(["one"])
    queue.decide(open().requestId, true, [0, 2])
    expect(await first).toEqual({ outcome: "approved", kept: [0, 2] })
    // The next card reads the board after the approved write.
    await reach(2)
    expect(runs).toEqual(["one"])
    queue.written()
    await reach(3)
    expect(events.map((e) => e.title ?? `${e.kind}:${e.outcome}:${e.kept}`)).toEqual(["one", "approvalResolved:approved:2", "two"])
    expect(runs).toEqual(["one", "two"])
    queue.decide(open().requestId, false, undefined)
    expect(await second).toEqual({ outcome: "cancelled" })
  })

  it("cards open in the order the calls came, however slow the first one is to read", async () => {
    const { events, queue, reach } = setup()
    let ready: () => void = () => {}
    const slow = new Promise<void>((resolve) => {
      ready = resolve
    })
    const runs: string[] = []
    void queue.ask(async () => {
      runs.push("slow")
      await slow
      return { card: card("slow") }
    }, signal())
    void queue.ask(shows("quick", runs), signal())
    await Promise.resolve()
    expect(runs).toEqual(["slow"])
    expect(events).toEqual([])
    ready()
    await reach(1)
    expect(events.map((e) => e.title)).toEqual(["slow"])
  })

  it("a prepare that refuses answers with its sentence, shows nothing, and the next one comes up", async () => {
    const { events, queue, reach } = setup()
    const refused = queue.ask(async () => ({ deny: "CEL-1 already has those labels; nothing to change." }), signal())
    void queue.ask(shows("two"), signal())
    expect(await refused).toEqual({ outcome: "refused", message: "CEL-1 already has those labels; nothing to change." })
    await reach(1)
    expect(events.map((e) => e.title ?? e.kind)).toEqual(["two"])
  })

  it("approve with every row unchecked is a cancel; with none named, all rows stay", async () => {
    const { queue, open, reach } = setup()
    const first = queue.ask(shows("one"), signal())
    await reach(1)
    queue.decide(open().requestId, true, [])
    expect(await first).toEqual({ outcome: "cancelled" })
    const second = queue.ask(shows("two"), signal())
    await reach(3)
    queue.decide(open().requestId, true, undefined)
    expect(await second).toEqual({ outcome: "approved", kept: [0, 1, 2] })
  })

  it("a decision for another card is ignored", async () => {
    const { events, queue, reach } = setup()
    void queue.ask(shows("one"), signal())
    await reach(1)
    queue.decide("nope", true, undefined)
    expect(events).toHaveLength(1)
  })

  it("an abort closes its card; a waiting one closes without ever being prepared or shown", async () => {
    const { events, queue, reach } = setup()
    const open = new AbortController()
    const waiting = new AbortController()
    const runs: string[] = []
    const answers: CardAnswer[] = []
    const first = queue.ask(shows("one", runs), open.signal).then((a) => answers.push(a))
    const second = queue.ask(shows("two", runs), waiting.signal).then((a) => answers.push(a))
    await reach(1)
    waiting.abort()
    await second
    expect(events.map((e) => e.title ?? e.kind)).toEqual(["one"])
    open.abort()
    await first
    expect(answers).toEqual([{ outcome: "closed" }, { outcome: "closed" }])
    expect(events.at(-1)).toMatchObject({ kind: "approvalResolved", outcome: "closed", kept: 0 })
    expect(runs).toEqual(["one"])
  })

  it("an abort while its card is being prepared closes it silently, and the card is never shown", async () => {
    const { events, queue } = setup()
    const stop = new AbortController()
    let ready: () => void = () => {}
    const prepared = new Promise<void>((resolve) => {
      ready = resolve
    })
    let shown: Promise<unknown> = Promise.resolve()
    const answer = queue.ask(() => (shown = prepared.then(() => ({ card: card("late") }))) as never, stop.signal)
    stop.abort()
    expect(await answer).toEqual({ outcome: "closed" })
    ready()
    await shown
    expect(events).toEqual([])
  })

  it("an auto card shows marked auto and is approved with every row at once; the next still waits for its write", async () => {
    const { events, queue, reach } = setup()
    const runs: string[] = []
    const first = queue.ask(shows("one", runs), signal(), () => true)
    void queue.ask(shows("two", runs), signal())
    expect(await first).toEqual({ outcome: "approved", kept: [0, 1, 2] })
    await reach(2)
    expect(events).toEqual([
      expect.objectContaining({ kind: "approvalRequested", title: "one", auto: true }),
      expect.objectContaining({ kind: "approvalResolved", outcome: "approved", kept: 3 }),
    ])
    expect(runs).toEqual(["one"])
    queue.written()
    await reach(3)
    expect(events.at(-1)).toMatchObject({ kind: "approvalRequested", title: "two" })
    expect(events.at(-1)).not.toHaveProperty("auto")
  })

  it("an auto card waits its turn behind a card waiting for a decision, and a refused one shows nothing", async () => {
    const { events, queue, open, reach } = setup()
    void queue.ask(shows("asks"), signal())
    const auto = queue.ask(shows("auto"), signal(), () => true)
    await reach(1)
    expect(events.map((e) => e.title)).toEqual(["asks"])
    queue.decide(open().requestId, false, undefined)
    expect(await auto).toEqual({ outcome: "approved", kept: [0, 1, 2] })
    queue.written()
    expect(await queue.ask(async () => ({ deny: "Old board." }), signal(), () => true)).toEqual({ outcome: "refused", message: "Old board." })
    expect(events.map((e) => e.title ?? e.outcome)).toEqual(["asks", "cancelled", "auto", "approved"])
  })

  it("auto is read when the card reaches the front: a call queued in auto shows a card to decide once the mode is back to ask", async () => {
    const { events, queue, open, reach } = setup()
    let mode: "ask" | "auto" = "auto"
    void queue.ask(shows("asks"), signal())
    const queued = queue.ask(shows("queued"), signal(), () => mode === "auto")
    await reach(1)
    mode = "ask"
    queue.decide(open().requestId, true, undefined)
    queue.written()
    await reach(3)
    expect(events.at(-1)).toMatchObject({ kind: "approvalRequested", title: "queued" })
    expect(events.at(-1)).not.toHaveProperty("auto")
    queue.decide(open().requestId, false, undefined)
    expect(await queued).toEqual({ outcome: "cancelled" })
  })

  it("closeAll closes the open card and every waiting one, showing none of the waiting", async () => {
    const { events, queue, reach } = setup()
    const answers = Promise.all([queue.ask(shows("one"), signal()), queue.ask(shows("two"), signal())])
    await reach(1)
    queue.closeAll()
    expect(await answers).toEqual([{ outcome: "closed" }, { outcome: "closed" }])
    expect(events.map((e) => e.title ?? `${e.kind}:${e.outcome}`)).toEqual(["one", "approvalResolved:closed"])
  })
})

describe("the user's MCP servers (CEL-241)", () => {
  const proxy = { name: "mcpproxy", source: "dynamic" }

  it("a tool of a server the query loaded goes to runsAtOnce, with the tool's own name", () => {
    expect(toolPolicy("mcp__mcpproxy__call_tool_read", proxy, ["mcpproxy"])).toEqual({ behavior: "external", server: "mcpproxy", tool: "call_tool_read" })
  })

  it("denies a server that wasn't switched on, one of another scope with a chosen name, and a tool name that isn't its own", () => {
    expect(toolPolicy("mcp__mcpproxy__call_tool_read", proxy, [])).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__other__x", { name: "other", source: "dynamic" }, ["mcpproxy"])).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__mcpproxy__x", { name: "mcpproxy", source: "user" }, ["mcpproxy"])).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__mcpproxy__x", { name: "mcpproxy", source: "managed" }, ["mcpproxy"])).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__cello__task_archive", proxy, ["mcpproxy"])).toMatchObject({ behavior: "deny" })
  })

  it("a server of the user's named cello never passes for Cello's own", () => {
    expect(toolPolicy("mcp__cello__task_list", { name: "cello", source: "dynamic" }, ["cello"])).toMatchObject({ behavior: "external" })
    expect(toolPolicy("mcp__cello__task_list", { name: "cello", source: "dynamic" }, [])).toMatchObject({ behavior: "deny" })
  })

  it("runsAtOnce: never for a server whose reads ask, whatever its tool says", () => {
    for (const annotations of [{ readOnly: true }, { readOnly: true, openWorld: false }, undefined]) expect(runsAtOnce(annotations, false)).toBe(false)
  })

  it("runsAtOnce, reads on: only a tool that says it only reads, and not that it destroys", () => {
    const table: Array<[Parameters<typeof runsAtOnce>[0], boolean]> = [
      [{ readOnly: true }, true],
      [{ readOnly: true, openWorld: true }, true],
      [{ readOnly: true, destructive: true }, false],
      [{ readOnly: false }, false],
      [{ destructive: true }, false],
      [{ openWorld: true }, false],
      [{}, false],
      [undefined, false],
    ]
    for (const [annotations, expected] of table) expect(runsAtOnce(annotations, true), JSON.stringify(annotations)).toBe(expected)
  })

  it("Full access adds no server: a call to anything but Cello's own and the servers switched on is denied before any mode is read (CEL-257)", () => {
    expect(toolPolicy("Bash", undefined, ["mcpproxy"])).toMatchObject({ behavior: "deny" })
    expect(toolPolicy("mcp__other__x", { name: "other", source: "dynamic" }, ["mcpproxy"])).toMatchObject({ behavior: "deny" })
  })

  it("runsAtOnce: a tool the user always allows runs whatever it says of itself, reads on or off (CEL-253)", () => {
    for (const annotations of [{ destructive: true }, { readOnly: false }, undefined]) {
      expect(runsAtOnce(annotations, false, true)).toBe(true)
      expect(runsAtOnce(annotations, false, false)).toBe(false)
    }
  })
})

describe("cardQueue: a call to one of the user's servers (CEL-241)", () => {
  const external = { toolUseId: "tu9", title: "mcpproxy · call_tool_write", server: "mcpproxy", tool: "call_tool_write", label: null, annotation: "none" as const, input: "{}", tail: null, length: 2 }
  const board = { toolUseId: "b", title: "board", verb: "Move", rows: [{ index: 0, key: "CEL-1", title: "T", changes: [] }] }
  const setup = () => {
    const events: Array<Record<string, unknown>> = []
    const queue = cardQueue((e) => void events.push(e))
    return { events, queue }
  }

  it("shows its card and waits for a decision", async () => {
    const { events, queue } = setup()
    const answer = queue.askExternal(external, new AbortController().signal)
    await Promise.resolve()
    // With no rows and a verb, so a page built before these cards reads one as a board card it can't approve.
    expect(events).toEqual([{ kind: "approvalRequested", requestId: expect.any(String), ...external, verb: "Run", rows: [] }])
    expect(events[0]).not.toHaveProperty("auto")
    queue.decide(events[0]!.requestId as string, true, undefined)
    expect(await answer).toEqual({ outcome: "approved", kept: [] })
  })

  it("in full, a call waiting behind an open card runs with no card of its own when its turn comes; the open one stays open (CEL-257)", async () => {
    const { events, queue } = setup()
    let full = false
    const open = queue.askExternal(external, new AbortController().signal, () => full)
    const waiting = queue.askExternal({ ...external, title: "waiting" }, new AbortController().signal, () => full)
    full = true
    expect(events.map((e) => e.title ?? e.outcome)).toEqual(["mcpproxy · call_tool_write"])
    queue.decide(events[0]!.requestId as string, false, undefined)
    expect(await open).toEqual({ outcome: "cancelled" })
    expect(await waiting).toEqual({ outcome: "approved", kept: [] })
    expect(events.map((e) => e.title ?? e.outcome)).toEqual(["mcpproxy · call_tool_write", "cancelled"])
  })

  it("in full, a turn that ends with calls waiting runs none of them: each closes (CEL-257)", async () => {
    const { events, queue } = setup()
    const turn = new AbortController()
    // As the chat makes them: one signal for each call, following the turn's.
    const signal = () => AbortSignal.any([new AbortController().signal, turn.signal])
    let full = false
    const answers = Promise.all(["one", "two", "three"].map((title) => queue.askExternal({ ...external, title }, signal(), () => full)))
    full = true
    turn.abort()
    expect(await answers).toEqual([{ outcome: "closed" }, { outcome: "closed" }, { outcome: "closed" }])
    expect(events.map((e) => e.title ?? e.outcome)).toEqual(["one", "closed"])
  })

  it("in auto mode, behind an auto board card, it still waits; deny is a cancel", async () => {
    const { events, queue } = setup()
    const auto = queue.ask(async () => ({ card: board }), new AbortController().signal, () => true)
    const answer = queue.askExternal(external, new AbortController().signal)
    expect(await auto).toMatchObject({ outcome: "approved" })
    queue.written()
    await Promise.resolve()
    const card = events.filter((e) => e.kind === "approvalRequested").at(-1)!
    expect(card).toMatchObject({ server: "mcpproxy" })
    expect(card).not.toHaveProperty("auto")
    queue.decide(card.requestId as string, false, undefined)
    expect(await answer).toEqual({ outcome: "cancelled" })
  })

  it("its approval lets the next card show at once: no board write follows it", async () => {
    const { events, queue } = setup()
    const first = queue.askExternal(external, new AbortController().signal)
    void queue.ask(async () => ({ card: board }), new AbortController().signal)
    await Promise.resolve()
    queue.decide(events[0]!.requestId as string, true, undefined)
    await first
    await new Promise<void>((resolve) => {
      queueMicrotask(resolve)
    })
    expect(events.at(-1)).toMatchObject({ kind: "approvalRequested", title: "board" })
  })
})
