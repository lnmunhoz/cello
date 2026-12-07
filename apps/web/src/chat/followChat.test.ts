import type { ChatItem } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { followDecision, turnStep, turnTarget } from "./followChat.ts"

const user = (text: string): ChatItem => ({ kind: "user", text })
const created = (toolUseId: string, keys: ReadonlyArray<string>): Extract<ChatItem, { kind: "tool" }> => ({
  kind: "tool",
  toolUseId,
  tool: "task_create",
  summary: `Created ${keys.length} tasks`,
  ok: true,
  items: { done: keys.map((key) => ({ key, title: key, link: "l", summary: `Created ${key} in Backlog` })), failed: null, notRun: [] },
})
const milestone: ChatItem = {
  kind: "tool",
  toolUseId: "m",
  tool: "milestone_save",
  summary: "Created milestone Brainstorming",
  ok: true,
  items: null,
  ref: { kind: "milestone", id: "m1", name: "Brainstorming" },
}
const doc: ChatItem = { ...milestone, toolUseId: "d", tool: "doc_publish", ref: { kind: "doc", projectKey: "CEL", slug: "plan", name: "Plan" } }

describe("turnTarget: the one thing the docked board opens after a turn", () => {
  it("a milestone beats the tasks made in it, whichever came first", () => {
    expect(turnTarget([user("go"), created("t", ["CEL-1", "CEL-2"]), milestone])).toEqual({ kind: "milestone", id: "m1", name: "Brainstorming" })
    expect(turnTarget([user("go"), milestone, created("t", ["CEL-1"]), doc])).toMatchObject({ kind: "milestone", id: "m1" })
  })

  it("a page beats tasks; one task opens; several stay a list to scroll to", () => {
    expect(turnTarget([user("go"), created("t", ["CEL-1"]), doc])).toMatchObject({ kind: "doc", slug: "plan" })
    expect(turnTarget([user("go"), created("t", ["cel-7"])])).toEqual({ kind: "task", key: "CEL-7", projectKey: "CEL", number: 7 })
    expect(turnTarget([user("go"), created("t", ["CEL-1"]), created("u", ["CEL-2"])])).toEqual({ kind: "tasks", keys: ["CEL-1", "CEL-2"] })
  })

  it("only the last turn counts, and moves or comments make nothing to open", () => {
    expect(turnTarget([user("a"), milestone, user("b")])).toBeNull()
    const moved: ChatItem = { ...created("t", ["CEL-1"]), tool: "task_update" }
    expect(turnTarget([user("a"), moved])).toBeNull()
    expect(turnTarget([])).toBeNull()
  })
})

describe("followDecision: jump, or a Go to pill", () => {
  it("jumps only when following, where it may jump, and the pane was left alone this turn", () => {
    const target = { kind: "task", key: "CEL-1", projectKey: "CEL", number: 1 } as const
    expect(followDecision(target, { follow: true, auto: true, interacted: false })).toBe("jump")
    expect(followDecision(target, { follow: true, auto: true, interacted: true })).toBe("pill")
    expect(followDecision(target, { follow: false, auto: true, interacted: false })).toBe("pill")
    // The floating chat over the full board never moves it.
    expect(followDecision(target, { follow: true, auto: false, interacted: false })).toBe("pill")
    expect(followDecision(null, { follow: true, auto: true, interacted: false })).toBeNull()
  })
})

describe("turnStep: a turn starting or ending in the same thread", () => {
  it("says started and ended; another thread is neither", () => {
    expect(turnStep({ sessionId: "a", running: false }, { sessionId: "a", running: true })).toBe("started")
    expect(turnStep({ sessionId: "a", running: true }, { sessionId: "a", running: false })).toBe("ended")
    expect(turnStep({ sessionId: "a", running: true }, { sessionId: "b", running: false })).toBeNull()
    expect(turnStep({ sessionId: "a", running: true }, { sessionId: "a", running: true })).toBeNull()
  })
})
