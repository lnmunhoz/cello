import { initialChatState, type ChatCommand, type ChatEvent, type ChatState } from "@cello/domain/chat"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import { describe, expect, it } from "vitest"
import type { DesktopChat, DesktopChatEvent, DesktopChatSnapshot } from "../lib/desktop.ts"
import { CHAT_FEATURES } from "@cello/domain/chatFeatures"
import { createChatStore } from "./chatAtom.ts"

const SESSION = "6f1c2a52-3b5e-4c43-9d8e-1a2b3c4d5e6f"

const fakeBridge = (initial: ChatState = initialChatState, initialSeq = 0) => {
  const listeners = new Set<(entry: DesktopChatEvent) => void>()
  const commands: ChatCommand[] = []
  const said: unknown[] = []
  let seq = initialSeq
  let resolveSnapshot!: (snap: DesktopChatSnapshot | null) => void
  let rejectSnapshot!: (error: unknown) => void
  let snapshotPromise = new Promise<DesktopChatSnapshot | null>((resolve, reject) => {
    resolveSnapshot = resolve
    rejectSnapshot = reject
  })
  const bridge: DesktopChat = {
    onEvent(listener, features) {
      said.push(features)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    snapshot(features) {
      said.push(features)
      return snapshotPromise
    },
    command(cmd) {
      commands.push(cmd)
    },
  }
  return {
    bridge,
    commands,
    listeners,
    said,
    emit(event: ChatEvent, customSeq?: number) {
      const nextSeq = customSeq ?? ++seq
      if (nextSeq > seq) seq = nextSeq
      for (const listener of listeners) listener({ seq: nextSeq, event })
    },
    settleSnapshot(state: ChatState | null = initial, snapSeq = seq) {
      resolveSnapshot(state === null ? null : { seq: snapSeq, state })
    },
    failSnapshot(error: unknown) {
      rejectSnapshot(error)
    },
    resetSnapshot(next: Promise<DesktopChatSnapshot | null>) {
      snapshotPromise = next
    },
  }
}

// oxlint-disable-next-line unicorn/no-useless-promise-resolve-reject -- the extra promise adds microtask ticks the tests wait for; `.then(() => {})` would be shorter
const flush = () => Promise.resolve().then(() => Promise.resolve())

describe("createChatStore: shared desktop chat atom (CEL-153)", () => {
  it("returns null outside the desktop app", () => {
    const registry = AtomRegistry.make()
    const store = createChatStore(() => undefined)
    expect(registry.get(store.atom)).toBeNull()
  })

  it("tells the app what this page knows as it listens and as it asks for the state, so a newer app sends it MCP events and Full access (CEL-241, CEL-257)", () => {
    const fake = fakeBridge()
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge)
    registry.mount(store.atom)
    expect(fake.said).toEqual([CHAT_FEATURES, CHAT_FEATURES])
  })

  it("a desktop app older than this page (no approval mode, model or effort) or newer (ones this page doesn't know) reads as ask, sonnet and low", async () => {
    const { approvalMode: _mode, model: _model, effort: _effort, ...older } = initialChatState
    const fake = fakeBridge(older as unknown as ChatState)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge)
    registry.get(store.atom)
    fake.settleSnapshot()
    await flush()
    expect(registry.get(store.atom)?.chat).toMatchObject({ approvalMode: "ask", model: "sonnet", effort: "low" })
    fake.emit({ kind: "snapshot", state: { ...initialChatState, approvalMode: "yolo", model: "gpt", effort: "ultra" } as unknown as ChatState })
    expect(registry.get(store.atom)?.chat).toMatchObject({ approvalMode: "ask", model: "sonnet", effort: "low" })
    fake.emit({ kind: "snapshot", state: { ...initialChatState, approvalMode: "auto", model: "opus", effort: "max" } })
    expect(registry.get(store.atom)?.chat).toMatchObject({ approvalMode: "auto", model: "opus", effort: "max" })
    fake.emit({ kind: "modelChanged", model: "gpt", effort: "ultra" } as unknown as ChatEvent)
    expect(registry.get(store.atom)?.chat).toMatchObject({ model: "sonnet", effort: "low" })
  })

  it("subscribes once, ignores events before snapshot, enters quiet checking for initial stopped state, and clears checking on status", async () => {
    const fake = fakeBridge(initialChatState)
    const registry = AtomRegistry.make()
    let time = 1_000
    const store = createChatStore(() => fake.bridge, () => time)

    // Two readers share the same single subscription.
    expect(registry.get(store.atom)).toBeNull()
    expect(registry.get(store.atom)).toBeNull()
    expect(fake.listeners.size).toBe(1)

    // Event already included in the snapshot (seq <= snapshot.seq) is ignored when the snapshot lands.
    fake.emit({ kind: "userMessage", id: "u0", text: "early" }, 1)
    expect(registry.get(store.atom)).toBeNull()

    // Snapshot settles with untouched initial state at seq 1 -> quiet checking + probes status once.
    fake.settleSnapshot(initialChatState, 1)
    await flush()
    expect(registry.get(store.atom)).toEqual({
      chat: initialChatState,
      checking: true,
      checkedAt: null,
      lastSend: null,
      pendingSend: null,
    })
    expect(fake.commands).toEqual([{ kind: "status" }])

    // Status arrives -> checking clears, checkedAt recorded.
    time = 2_500
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } }, 2)
    expect(registry.get(store.atom)).toMatchObject({
      checking: false,
      checkedAt: 2_500,
      chat: { status: { status: "ready" } },
    })
  })

  it("buffers events arriving before snapshot resolves, discarding seq <= snapshot.seq and applying seq > snapshot.seq", async () => {
    const runningSnap: ChatState = {
      ...initialChatState,
      status: { status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } },
      sessionId: SESSION,
      running: true,
      items: [{ kind: "user", text: "status?" }],
    }
    const fake = fakeBridge(runningSnap)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 3_000)

    expect(registry.get(store.atom)).toBeNull()

    // Event before snapshot was taken (seq 2 <= snapshot.seq 2): already reflected in runningSnap.
    fake.emit({ kind: "userMessage", id: "u1", text: "status?" }, 2)
    // Events after main took the snapshot at seq 2, arriving over CHAT_EVENT before invoke(CHAT_SNAPSHOT) resolves.
    fake.emit({ kind: "delta", messageId: "m1", text: "All clear." }, 3)
    fake.emit({ kind: "turnEnded", reason: "done" }, 4)
    expect(registry.get(store.atom)).toBeNull()

    fake.settleSnapshot(runningSnap, 2)
    await flush()

    // seq 2 wasn't duplicated; seq 3 and seq 4 were replayed so running doesn't stick at true.
    expect(registry.get(store.atom)).toMatchObject({
      checking: false,
      chat: {
        running: false,
        items: [
          { kind: "user", text: "status?" },
          { kind: "assistant", id: "m1", text: "All clear." },
        ],
      },
    })

    // A stale event after settle (seq <= 4) is also ignored.
    fake.emit({ kind: "delta", messageId: "m1", text: " duplicate" }, 4)
    expect(registry.get(store.atom)?.chat.items).toEqual([
      { kind: "user", text: "status?" },
      { kind: "assistant", id: "m1", text: "All clear." },
    ])
  })

  it("does not probe or flash checking when snapshot is already off or ready", async () => {
    const off: ChatState = { ...initialChatState, status: { status: "off", detail: null, claude: null } }
    const fake = fakeBridge(off)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 5_000)

    registry.get(store.atom)
    fake.settleSnapshot(off)
    await flush()
    expect(registry.get(store.atom)).toEqual({ chat: off, checking: false, checkedAt: null, lastSend: null, pendingSend: null })
    expect(fake.commands).toEqual([])
  })

  it("sets checking on Retry/Restart and setEnabled(true), clears on child-exited or snapshot, and remembers lastSend until thread switch", async () => {
    const ready: ChatState = { ...initialChatState, status: { status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } } }
    const fake = fakeBridge(ready)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 9_000)

    registry.get(store.atom)
    fake.settleSnapshot(ready)
    await flush()

    const sendCmd: Extract<ChatCommand, { kind: "send" }> = {
      kind: "send",
      text: "what's in progress?",
      workspaceId: "w1",
      projectKey: "CEL",
      taskKey: null,
    }
    expect(store.command(sendCmd)).toBe(true)
    expect(registry.get(store.atom)?.lastSend).toEqual(sendCmd)
    expect(registry.get(store.atom)?.pendingSend).toBe("what's in progress?")

    // Retry sets checking until status comes back.
    store.command({ kind: "status" })
    expect(registry.get(store.atom)?.checking).toBe(true)

    // Child exit clears checking and pendingSend too.
    fake.emit({ kind: "error", error: "child-exited", message: "Chat stopped.", resetsAt: null })
    expect(registry.get(store.atom)?.checking).toBe(false)
    expect(registry.get(store.atom)?.pendingSend).toBeNull()
    expect(registry.get(store.atom)?.chat.status.status).toBe("stopped")

    // Re-enabling sets checking; an immediate snapshot from ChatHost.#ensure() keeps checking until status arrives.
    store.command({ kind: "setEnabled", on: true })
    expect(registry.get(store.atom)?.checking).toBe(true)
    fake.emit({ kind: "snapshot", state: initialChatState })
    expect(registry.get(store.atom)).toEqual({
      chat: initialChatState,
      checking: true,
      checkedAt: 9_000,
      lastSend: null,
      pendingSend: null,
    })

    // Status resolves checking; a snapshot when not checking (board switch) leaves checking false.
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } })
    expect(registry.get(store.atom)?.checking).toBe(false)
    fake.emit({ kind: "snapshot", state: initialChatState })
    expect(registry.get(store.atom)).toEqual({
      chat: initialChatState,
      checking: false,
      checkedAt: null,
      lastSend: null,
      pendingSend: null,
    })

    // Thread switch clears lastSend.
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } })
    expect(store.command(sendCmd)).toBe(true)
    fake.emit({ kind: "threadOpened", sessionId: SESSION, mode: "live", items: [] })
    expect(registry.get(store.atom)?.lastSend).toBeNull()
    expect(registry.get(store.atom)?.pendingSend).toBeNull()
  })

  it("Restart on a stopped empty thread keeps checking across ChatHost.#ensure()'s immediate snapshot until status arrives", async () => {
    const stoppedEmpty: ChatState = {
      ...initialChatState,
      status: { status: "stopped", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } },
      sessionId: SESSION,
      items: [],
    }
    const fake = fakeBridge(stoppedEmpty)
    const registry = AtomRegistry.make()
    let time = 5_000
    const store = createChatStore(() => fake.bridge, () => time)

    registry.get(store.atom)
    fake.settleSnapshot(stoppedEmpty, 1)
    await flush()
    expect(registry.get(store.atom)).toMatchObject({ checking: false, checkedAt: 5_000 })

    // User clicks Restart -> checking becomes true.
    store.command({ kind: "status" })
    expect(registry.get(store.atom)?.checking).toBe(true)

    // ChatHost.#ensure() clears the empty sessionId synchronously via snapshot while status is still probing.
    fake.emit({ kind: "snapshot", state: { ...stoppedEmpty, sessionId: null } }, 2)
    expect(registry.get(store.atom)).toMatchObject({
      checking: true,
      checkedAt: 5_000,
      chat: { sessionId: null, status: { status: "stopped" } },
    })

    // Checking clears only once the status event arrives.
    time = 6_000
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } }, 3)
    expect(registry.get(store.atom)).toMatchObject({
      checking: false,
      checkedAt: 6_000,
      chat: { status: { status: "ready" } },
    })
  })

  it("tracks optimistic pendingSend on Send, refuses a second Send, and clears on userMessage, error, non-ready status, or stop", async () => {
    const ready: ChatState = { ...initialChatState, status: { status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } } }
    const fake = fakeBridge(ready)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 4_000)

    registry.get(store.atom)
    fake.settleSnapshot(ready)
    await flush()

    const first: Extract<ChatCommand, { kind: "send" }> = { kind: "send", text: "first", workspaceId: "w1", projectKey: "CEL", taskKey: null }
    const second: Extract<ChatCommand, { kind: "send" }> = { kind: "send", text: "second", workspaceId: "w1", projectKey: "CEL", taskKey: null }

    expect(store.command(first)).toBe(true)
    expect(registry.get(store.atom)?.pendingSend).toBe("first")
    // Second Send while pending is refused and never reaches the bridge.
    expect(store.command(second)).toBe(false)
    expect(fake.commands).toEqual([first])
    expect(registry.get(store.atom)?.pendingSend).toBe("first")

    // Clears when userMessage arrives.
    fake.emit({ kind: "userMessage", id: "u1", text: "first" })
    expect(registry.get(store.atom)?.pendingSend).toBeNull()
    expect(registry.get(store.atom)?.chat.running).toBe(true)
    // Refused while running too.
    expect(store.command(second)).toBe(false)
    fake.emit({ kind: "turnEnded", reason: "done" })

    // Clears on error.
    expect(store.command(second)).toBe(true)
    expect(registry.get(store.atom)?.pendingSend).toBe("second")
    fake.emit({ kind: "error", error: "overloaded", message: "Busy", resetsAt: null })
    expect(registry.get(store.atom)?.pendingSend).toBeNull()

    // Clears on non-ready status (ready status keeps pendingSend).
    expect(store.command(first)).toBe(true)
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } })
    expect(registry.get(store.atom)?.pendingSend).toBe("first")
    fake.emit({ kind: "status", status: "signed-out", detail: "Signed out", claude: null })
    expect(registry.get(store.atom)?.pendingSend).toBeNull()
    // Refused when not ready.
    expect(store.command(second)).toBe(false)

    // Stop while pending clears pendingSend so Stop cancels an unstarted send cleanly.
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } })
    expect(store.command(first)).toBe(true)
    expect(store.command({ kind: "stop" })).toBe(true)
    expect(registry.get(store.atom)?.pendingSend).toBeNull()
  })

  it("refuses Send while an approval card is open and allows it again once resolved", async () => {
    const ready: ChatState = {
      ...initialChatState,
      status: { status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } },
      openCard: {
        kind: "approvalRequested",
        requestId: "r1",
        toolUseId: "tu1",
        title: "Move CEL-1 to Todo",
        verb: "Move",
        rows: [{ index: 0, key: "CEL-1", title: "Sidebar", changes: [{ field: "column", from: "Backlog", to: "Todo" }] }],
      },
    }
    const fake = fakeBridge(ready)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 6_000)

    registry.get(store.atom)
    fake.settleSnapshot(ready)
    await flush()

    const sendCmd: Extract<ChatCommand, { kind: "send" }> = {
      kind: "send",
      text: "follow up",
      workspaceId: "w1",
      projectKey: "CEL",
      taskKey: null,
    }
    expect(store.command(sendCmd)).toBe(false)
    expect(fake.commands).toEqual([])

    expect(store.command({ kind: "decide", requestId: "r1", allow: false })).toBe(true)
    fake.emit({ kind: "approvalResolved", requestId: "r1", outcome: "cancelled", kept: 0 })
    expect(store.command(sendCmd)).toBe(true)
  })

  it("settles with cannot-start and working Retry when snapshot resolves null", async () => {
    const fake = fakeBridge(initialChatState)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 7_000)

    registry.get(store.atom)
    fake.settleSnapshot(null)
    await flush()

    expect(registry.get(store.atom)).toMatchObject({
      checking: false,
      checkedAt: 7_000,
      chat: { status: { status: "cannot-start" } },
    })

    // Retry still works because the store settled.
    store.command({ kind: "status" })
    expect(registry.get(store.atom)?.checking).toBe(true)
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } })
    expect(registry.get(store.atom)).toMatchObject({ checking: false, chat: { status: { status: "ready" } } })
  })

  it("settles with cannot-start and working Retry when snapshot rejects", async () => {
    const fake = fakeBridge(initialChatState)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 8_000)

    registry.get(store.atom)
    fake.failSnapshot(new Error("IPC disconnected"))
    await flush()

    expect(registry.get(store.atom)).toMatchObject({
      checking: false,
      checkedAt: 8_000,
      chat: { status: { status: "cannot-start" } },
    })

    store.command({ kind: "status" })
    fake.emit({ kind: "status", status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } })
    expect(registry.get(store.atom)).toMatchObject({ checking: false, chat: { status: { status: "ready" } } })
  })

  it("passiveAtom observes openCard and live events over the same single subscription without probing status until atom is read", async () => {
    const fake = fakeBridge(initialChatState)
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge, () => 10_000)

    // Reading passiveAtom subscribes once and fetches snapshot, but never spawns chat via status.
    expect(registry.get(store.passiveAtom)).toBeNull()
    expect(fake.listeners.size).toBe(1)
    fake.settleSnapshot(initialChatState, 0)
    await flush()
    expect(registry.get(store.passiveAtom)).toMatchObject({ checking: false, chat: { openCard: null } })
    expect(fake.commands).toEqual([])

    // Once an active chat surface reads store.atom, it probes status once without adding a second listener.
    expect(registry.get(store.atom)).toMatchObject({ checking: true })
    expect(fake.listeners.size).toBe(1)
    expect(fake.commands).toEqual([{ kind: "status" }])

    // Live approvalRequested updates passiveAtom immediately.
    fake.emit({
      kind: "approvalRequested",
      requestId: "r-badge",
      toolUseId: "tu-badge",
      title: "Move THAI-1 to Backlog",
      verb: "Move",
      rows: [{ index: 0, key: "THAI-1", title: "Search", changes: [{ field: "column", from: "Todo", to: "Backlog" }] }],
    })
    expect(registry.get(store.passiveAtom)?.chat.openCard?.requestId).toBe("r-badge")
  })

  it("returns false when the bridge throws, and a failed Send keeps no pending message", async () => {
    const fake = fakeBridge({ ...initialChatState, status: { ...initialChatState.status, status: "ready" }, sessionId: SESSION, mode: "live" })
    const registry = AtomRegistry.make()
    const store = createChatStore(() => fake.bridge)
    registry.get(store.atom)
    fake.settleSnapshot()
    await flush()
    fake.bridge.command = () => {
      throw new Error("ipc closed")
    }
    expect(store.command({ kind: "decide", requestId: "r1", allow: false })).toBe(false)
    expect(store.command({ kind: "send", text: "hi", workspaceId: "w1", projectKey: null, taskKey: null })).toBe(false)
    expect(registry.get(store.atom)?.pendingSend).toBeNull()
  })
})
