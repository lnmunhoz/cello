import { type ChatCommand, type ChatState, initialChatState } from "@cello/domain/chat"
import * as Atom from "effect/reactivity/Atom"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import { describe, expect, it } from "vitest"
import type { ChatStoreState } from "./chatAtom.ts"
import { busyThread, createHomeFlow, homeSendStep, openThreadStep, panelThreadsAtom, type ChatAddress } from "./homeFlow.ts"

const A = "6f1c2a52-3b5e-4c43-9d8e-1a2b3c4d5e6f"
const B = "7f1c2a52-3b5e-4c43-9d8e-1a2b3c4d5e6f"
const state = (over: Partial<ChatState> = {}): ChatState => ({ ...initialChatState, status: { status: "ready", detail: null, claude: null }, ...over })
const boardError = { error: "board" as const, message: "Can't reach the Cello board.", resetsAt: null }

describe("homeSendStep: a send from Chat home is done when its message lands, and failed when a new error does", () => {
  it("waits for a new thread before dispatching a queued send", () => {
    const send = { text: "hi", beforeId: A, errorBefore: null, dispatched: false }
    expect(homeSendStep(send, state({ sessionId: A }), null)).toEqual({ kind: "wait" })
    expect(homeSendStep(send, state({ sessionId: B }), null)).toEqual({ kind: "dispatch" })
  })

  it("is sent once the user's message is in the thread and nothing is pending", () => {
    const send = { text: "hi", beforeId: null, errorBefore: null, dispatched: true }
    expect(homeSendStep(send, state({ sessionId: A }), "hi")).toEqual({ kind: "wait" })
    expect(homeSendStep(send, state({ sessionId: A, items: [{ kind: "user", text: "hi" }], running: true }), null)).toEqual({ kind: "sent", sessionId: A })
  })

  it("fails on an error that arrived after the send, keeping an older one from counting", () => {
    const old = { ...boardError, message: "old" }
    const send = { text: "hi", beforeId: A, errorBefore: old, dispatched: true }
    expect(homeSendStep(send, state({ sessionId: A, error: old }), null)).toEqual({ kind: "wait" })
    expect(homeSendStep(send, state({ sessionId: A, error: boardError }), null)).toEqual({ kind: "failed", message: "Can't reach the Cello board." })
  })

  it("dispatches only into the empty live thread its newChat opened, never into another thread that opened meanwhile", () => {
    const send = { text: "hi", beforeId: A, errorBefore: null, dispatched: false }
    expect(homeSendStep(send, state({ sessionId: B, items: [{ kind: "user", text: "older" }] }), null)).toEqual({ kind: "wait" })
    expect(homeSendStep(send, state({ sessionId: B, mode: "read-only" }), null)).toEqual({ kind: "wait" })
    expect(homeSendStep(send, state({ sessionId: B }), null)).toEqual({ kind: "dispatch" })
  })

  it("is cut off when chat stops being ready with no error (signed out, stopped, can't start), before or after dispatching", () => {
    for (const status of ["signed-out", "stopped", "cannot-start"] as const) {
      const chat = state({ sessionId: A, status: { status, detail: null, claude: null } })
      expect(homeSendStep({ text: "hi", beforeId: A, errorBefore: null, dispatched: false }, chat, null)).toEqual({ kind: "cut-off" })
      expect(homeSendStep({ text: "hi", beforeId: null, errorBefore: null, dispatched: true }, chat, "hi")).toEqual({ kind: "cut-off" })
    }
  })

  it("fails when a new chat can't start", () => {
    const send = { text: "hi", beforeId: A, errorBefore: null, dispatched: false }
    expect(homeSendStep(send, state({ sessionId: A, error: boardError }), null)).toEqual({ kind: "failed", message: "Can't reach the Cello board." })
  })
})

describe("openThreadStep", () => {
  it("is lost when chat stops being ready before the thread opened: the request is forgotten so it's sent again", () => {
    const request = { sessionId: B, errorBefore: null }
    for (const status of ["stopped", "cannot-start", "signed-out"] as const) {
      expect(openThreadStep(request, state({ sessionId: A, status: { status, detail: null, claude: null } }))).toEqual({ kind: "lost" })
    }
  })

  it("is opened when the thread is the live one, failed on a new error, else waits", () => {
    const request = { sessionId: B, errorBefore: null }
    expect(openThreadStep(request, state({ sessionId: A }))).toEqual({ kind: "wait" })
    expect(openThreadStep(request, state({ sessionId: B }))).toEqual({ kind: "opened" })
    expect(openThreadStep(request, state({ sessionId: A, error: { ...boardError, error: "other", message: "Can't read that chat." } }))).toEqual({
      kind: "failed",
      message: "Can't read that chat.",
    })
  })
})

describe("busyThread: the live thread a new chat or another thread would cut off", () => {
  it("is the live thread while it runs or waits on a card", () => {
    const threads = [{ sessionId: A, title: "Tidy Todo", updatedAt: 1 }]
    expect(busyThread(state({ sessionId: A, threads }), null)).toBeNull()
    expect(busyThread(state({ sessionId: A, threads, running: true }), null)).toEqual({ sessionId: A, title: "Tidy Todo" })
    const card = { kind: "approvalRequested" as const, requestId: "r", toolUseId: "t", title: "Move", verb: "Move", rows: [] }
    expect(busyThread(state({ sessionId: B, threads, openCard: card }), null)).toEqual({ sessionId: B, title: null })
    expect(busyThread(state({ sessionId: null, running: true }), null)).toBeNull()
  })

  it("is the live thread while a send to it hasn't landed yet", () => {
    expect(busyThread(state({ sessionId: A }), "hi")).toEqual({ sessionId: A, title: null })
    expect(busyThread(state({ sessionId: A }), null)).toBeNull()
  })
})

const ready = (over: Partial<ChatState> = {}): ChatStoreState => ({ chat: state(over), checking: false, checkedAt: 1, lastSend: null, pendingSend: null })

/**
 * The flow over a chat it can set, an address bar it can move and a command that records. Like the real store, a
 * send it accepts shows as pending at once, so the flow hears of it while it is still dispatching.
 */
const setup = (initial: ChatStoreState | null, address: ChatAddress | "off" = null) => {
  // The registry's own tasks (removing an atom nobody reads) wait here until the test runs them.
  const tasks: Array<() => void> = []
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task)
      return () => undefined
    },
  })
  const chat = Atom.make<ChatStoreState | null>(initial)
  const commands: ChatCommand[] = []
  const went: Array<readonly [string, string | null]> = []
  const listeners = new Set<() => void>()
  let at: ChatAddress = address === "off" ? undefined : address
  let accept = true
  const flow = createHomeFlow({
    chat,
    command: (command) => {
      commands.push(command)
      const now = registry.get(chat)
      if (accept && command.kind === "send" && now) registry.set(chat, { ...now, lastSend: command, pendingSend: command.text })
      return accept
    },
    route: {
      current: () => at,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      go: (sessionId, project) => went.push([sessionId, project]),
    },
  })
  const unmount = registry.subscribe(flow.atom, () => {})
  return {
    flow,
    commands,
    went,
    listeners,
    unmount,
    state: () => registry.get(flow.atom),
    chat: () => registry.get(chat),
    setChat: (next: ChatStoreState | null) => registry.set(chat, next),
    moveTo: (next: ChatAddress) => {
      at = next
      for (const listener of listeners) listener()
    },
    refuse: () => {
      accept = false
    },
    runTasks: () => {
      for (const task of tasks.splice(0)) task()
    },
  }
}

describe("createHomeFlow: Chat home's flows, out of the page", () => {
  it("lists the threads when it opens on a ready chat, when chat turns ready, and on each move between home and a thread", () => {
    const t = setup({ ...ready(), chat: state({ status: { status: "stopped", detail: null, claude: null } }) })
    expect(t.commands).toEqual([])
    t.setChat(ready())
    expect(t.commands).toEqual([{ kind: "listThreads" }])
    t.setChat(ready({ items: [{ kind: "user", text: "hi" }] }))
    expect(t.commands).toEqual([{ kind: "listThreads" }])
    t.moveTo(A)
    expect(t.commands.filter((c) => c.kind === "listThreads")).toHaveLength(2)
  })

  it("opens the thread the address names once, then forgets the request when it's the live one", () => {
    const t = setup(ready({ sessionId: B }), A)
    expect(t.commands).toEqual([{ kind: "listThreads" }, { kind: "openThread", sessionId: A }])
    expect(t.state().openRequest).toEqual({ sessionId: A, errorBefore: null })
    t.setChat(ready({ sessionId: B, items: [{ kind: "user", text: "still B" }] }))
    expect(t.commands.filter((c) => c.kind === "openThread")).toHaveLength(1)
    t.setChat(ready({ sessionId: A }))
    expect(t.state().openRequest).toBeNull()
  })

  it("never opens over a busy live thread, and opens once it's free", () => {
    const t = setup(ready({ sessionId: B, running: true }), A)
    expect(t.commands).toEqual([{ kind: "listThreads" }])
    t.setChat(ready({ sessionId: B }))
    expect(t.commands).toContainEqual({ kind: "openThread", sessionId: A })
  })

  it("shows why an open failed, and Try again asks once more", () => {
    const t = setup(ready({ sessionId: B }), A)
    t.setChat(ready({ sessionId: B, error: { ...boardError, error: "other", message: "That thread is gone from this Mac." } }))
    expect(t.state().openFailure).toEqual({ sessionId: A, message: "That thread is gone from this Mac." })
    t.flow.retryOpen()
    expect(t.state().openFailure).toBeNull()
    expect(t.commands.filter((c) => c.kind === "openThread")).toHaveLength(2)
  })

  it("asks again once chat is ready when it stopped before answering, and says so when the bridge can't take it", () => {
    const t = setup(ready({ sessionId: B }), A)
    t.setChat(ready({ sessionId: B, status: { status: "stopped", detail: null, claude: null } }))
    expect(t.state().openRequest).toBeNull()
    t.setChat(ready({ sessionId: B }))
    expect(t.commands.filter((c) => c.kind === "openThread")).toHaveLength(2)

    const refused = setup(ready({ sessionId: B }), null)
    refused.refuse()
    refused.moveTo(A)
    expect(refused.state().openFailure).toEqual({ sessionId: A, message: "Couldn't reach chat. Try again." })
  })

  it("sends from home into the fresh thread, keeps the draft until the message lands, then goes to the thread", () => {
    const t = setup(ready({ sessionId: A }))
    t.flow.setDraft(" hi ")
    t.flow.sendFromHome({ workspaceId: "w1", projectKey: "CEL" })
    const send = { kind: "send", text: "hi", workspaceId: "w1", projectKey: "CEL", taskKey: null }
    expect(t.commands).toEqual([{ kind: "listThreads" }, send])
    expect(t.state().draft).toBe(" hi ")
    expect(t.state().homeSend).toMatchObject({ dispatched: true })

    t.setChat({ ...ready({ sessionId: A, items: [{ kind: "user", text: "hi" }], running: true }), pendingSend: null })
    expect(t.state()).toMatchObject({ draft: "", homeSend: null, scrollTrigger: 1 })
    expect(t.went).toEqual([[A, "CEL"]])
  })

  it("sends a message's files by id, and a message of only files says so; the composer empties once it's taken (CEL-245)", () => {
    const t = setup(ready({ sessionId: A }))
    let emptied = 0
    t.flow.sendFromHome({ workspaceId: "w1", projectKey: "CEL" }, { files: ["f1", "f2"], taken: () => (emptied += 1) })
    expect(t.commands.at(-1)).toEqual({ kind: "send", text: "Attached files.", workspaceId: "w1", projectKey: "CEL", taskKey: null, files: ["f1", "f2"] })
    expect(emptied).toBe(1)
  })

  it("sends in the thread with the milestone or page the docked board shows (CEL-254)", () => {
    const t = setup(ready({ sessionId: A, items: [{ kind: "user", text: "older" }] }), A)
    t.flow.setDraft("add tasks here")
    t.flow.sendInThread({ workspaceId: "w1", projectKey: "CEL", taskKey: null, page: { kind: "milestone", id: "m1" } })
    expect(t.commands.at(-1)).toEqual({ kind: "send", text: "add tasks here", workspaceId: "w1", projectKey: "CEL", taskKey: null, page: { kind: "milestone", id: "m1" } })
    t.setChat(ready({ sessionId: A, items: [{ kind: "user", text: "add tasks here" }] }))
    t.flow.setDraft("again")
    t.flow.sendInThread({ workspaceId: "w1", projectKey: "CEL", taskKey: null, page: null })
    expect(t.commands.at(-1)).toEqual({ kind: "send", text: "again", workspaceId: "w1", projectKey: "CEL", taskKey: null })
  })

  it("sends nothing with no words and no files", () => {
    const t = setup(ready({ sessionId: A }))
    let emptied = 0
    t.flow.sendFromHome({ workspaceId: "w1", projectKey: "CEL" }, { files: [], taken: () => (emptied += 1) })
    expect(t.commands).toEqual([{ kind: "listThreads" }])
    expect(emptied).toBe(0)
  })

  it("starts a new chat first when another thread shows, and sends once its fresh thread is there", () => {
    const t = setup(ready({ sessionId: A, items: [{ kind: "user", text: "older" }] }))
    t.flow.setDraft("hi")
    t.flow.sendFromHome({ workspaceId: "w1", projectKey: null })
    expect(t.commands).toEqual([{ kind: "listThreads" }, { kind: "newChat" }])
    t.setChat(ready({ sessionId: B }))
    expect(t.commands.at(-1)).toEqual({ kind: "send", text: "hi", workspaceId: "w1", projectKey: null, taskKey: null })
    // The send shows as pending while it dispatches; that's no reason to send it twice.
    expect(t.commands.filter((c) => c.kind === "send")).toHaveLength(1)
    expect(t.state().homeSend).toMatchObject({ dispatched: true })
  })

  it("keeps the draft and shows why when the send fails, and when the bridge can't take it", () => {
    const t = setup(ready({ sessionId: A }))
    t.flow.setDraft("hi")
    t.flow.sendFromHome({ workspaceId: "w1", projectKey: null })
    t.setChat({ ...ready({ sessionId: A, error: { ...boardError, error: "overloaded", message: "Claude is overloaded right now." } }), pendingSend: null })
    expect(t.state()).toMatchObject({ draft: "hi", homeSend: null, homeError: "Claude is overloaded right now." })

    const refused = setup(ready({ sessionId: A }))
    refused.refuse()
    refused.flow.setDraft("hi")
    refused.flow.sendFromHome({ workspaceId: "w1", projectKey: null })
    expect(refused.state()).toMatchObject({ draft: "hi", homeSend: null, homeError: "Couldn't reach chat. Try again." })
  })

  it("drops a send from home and an open request when the address moves on", () => {
    const t = setup(ready({ sessionId: A, items: [{ kind: "user", text: "older" }] }))
    t.flow.setDraft("hi")
    t.flow.sendFromHome({ workspaceId: "w1", projectKey: null })
    t.moveTo(B)
    expect(t.state().homeSend).toBeNull()
    expect(t.state().openRequest).toEqual({ sessionId: B, errorBefore: null })
    t.moveTo(null)
    expect(t.state().openRequest).toBeNull()
  })

  it("lands on the thread a new chat started from here opens, unless it fails first", () => {
    const t = setup(ready({ sessionId: A, mode: "read-only" }), A)
    t.flow.startFrom(A, "CEL")
    expect(t.commands.at(-1)).toEqual({ kind: "newChat", seed: A })
    t.setChat(ready({ sessionId: B }))
    expect(t.went).toEqual([[B, "CEL"]])
    expect(t.state().scrollTrigger).toBe(1)

    const failed = setup(ready({ sessionId: A, mode: "read-only" }), A)
    failed.flow.startFrom(A, null)
    failed.setChat(ready({ sessionId: A, mode: "read-only", error: boardError }))
    failed.setChat(ready({ sessionId: B }))
    expect(failed.went).toEqual([])
  })

  it("stays where the address went when it moves before a new chat started from here opens (the Chat link, Back)", () => {
    const t = setup(ready({ sessionId: A, mode: "read-only" }), A)
    t.flow.startFrom(A, "CEL")
    t.moveTo(null)
    t.setChat(ready({ sessionId: B }))
    expect(t.went).toEqual([])
  })

  it("does nothing off the chat pages, and ends its subscriptions and state when the page goes", () => {
    const t = setup(ready({ sessionId: B }), "off")
    expect(t.commands).toEqual([])
    t.moveTo(A)
    expect(t.commands).toContainEqual({ kind: "openThread", sessionId: A })
    t.flow.setDraft("hi")

    t.unmount()
    t.runTasks()
    expect(t.listeners.size).toBe(0)
    const before = t.commands.length
    t.setChat(ready({ sessionId: B, status: { status: "stopped", detail: null, claude: null } }))
    t.setChat(ready({ sessionId: B }))
    expect(t.commands).toHaveLength(before)
    expect(t.state().draft).toBe("")
  })
})

describe("panelThreadsAtom: the docked panel lists the threads while it's open", () => {
  it("lists them when it opens on a ready chat and each time chat turns ready again", () => {
    const registry = AtomRegistry.make()
    const chat = Atom.make<ChatStoreState | null>(ready())
    const commands: ChatCommand[] = []
    const atom = panelThreadsAtom(chat, (command) => commands.push(command) > 0)
    const unmount = registry.mount(atom)
    expect(commands).toEqual([{ kind: "listThreads" }])
    registry.set(chat, ready({ items: [{ kind: "user", text: "hi" }] }))
    expect(commands).toHaveLength(1)
    registry.set(chat, ready({ status: { status: "stopped", detail: null, claude: null } }))
    registry.set(chat, ready())
    expect(commands).toHaveLength(2)
    unmount()
  })
})
