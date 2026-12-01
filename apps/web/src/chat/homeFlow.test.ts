import { type ChatState, initialChatState } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { busyThread, homeSendStep, openThreadStep } from "./homeFlow.ts"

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

  it("fails when a new chat can't start", () => {
    const send = { text: "hi", beforeId: A, errorBefore: null, dispatched: false }
    expect(homeSendStep(send, state({ sessionId: A, error: boardError }), null)).toEqual({ kind: "failed", message: "Can't reach the Cello board." })
  })
})

describe("openThreadStep", () => {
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
    expect(busyThread(state({ sessionId: A, threads }))).toBeNull()
    expect(busyThread(state({ sessionId: A, threads, running: true }))).toEqual({ sessionId: A, title: "Tidy Todo" })
    const card = { kind: "approvalRequested" as const, requestId: "r", toolUseId: "t", title: "Move", verb: "Move", rows: [] }
    expect(busyThread(state({ sessionId: B, threads, openCard: card }))).toEqual({ sessionId: B, title: null })
    expect(busyThread(state({ sessionId: null, running: true }))).toBeNull()
  })
})
