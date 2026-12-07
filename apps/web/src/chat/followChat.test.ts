import type { ChatItem } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { followDecision, paneRoute, turnStep, turnTarget, type TurnWatch } from "./followChat.ts"

const user = (text: string): ChatItem => ({ kind: "user", text })
const created = (toolUseId: string, keys: ReadonlyArray<string>): Extract<ChatItem, { kind: "tool" }> => ({
  kind: "tool",
  toolUseId,
  tool: "task_create",
  summary: `Created ${keys.length} tasks`,
  ok: true,
  items: { done: keys.map((key) => ({ key, title: key, link: "l", summary: `Created ${key} in Backlog` })), failed: null, notRun: [] },
})
const milestone: Extract<ChatItem, { kind: "tool" }> = {
  kind: "tool",
  toolUseId: "m",
  tool: "milestone_save",
  summary: "Created milestone Brainstorming",
  ok: true,
  items: null,
  ref: { kind: "milestone", id: "m1", projectKey: "CEL", name: "Brainstorming", created: true },
}
const doc: ChatItem = {
  ...milestone,
  toolUseId: "d",
  tool: "doc_publish",
  ref: { kind: "doc", projectKey: "CEL", slug: "plan", name: "Plan", created: true },
}

describe("turnTarget: the one thing the docked board opens after a turn", () => {
  it("a milestone beats the tasks made in it, whichever came first", () => {
    expect(turnTarget([user("go"), created("t", ["CEL-1", "CEL-2"]), milestone])).toEqual(milestone.ref)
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

  it("only what the turn made: an edited or closed milestone, or a page published again, doesn't beat a new task", () => {
    const edited: ChatItem = { ...milestone, summary: "Renamed milestone", ref: { ...milestone.ref!, created: false } }
    const republished: ChatItem = { ...doc, ref: { kind: "doc", projectKey: "CEL", slug: "plan", name: "Plan", created: false } }
    expect(turnTarget([user("go"), edited, republished, created("t", ["CEL-3"])])).toMatchObject({ kind: "task", key: "CEL-3" })
    expect(turnTarget([user("go"), edited])).toBeNull()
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

describe("turnStep: a turn starting, ending, or another thread", () => {
  const idle: TurnWatch = { sessionId: "a", running: false, from: 0 }

  it("a turn ends with what it made since it started; nothing changed is no step", () => {
    const start = turnStep(idle, { sessionId: "a", running: true }, [user("old")])
    expect(start).toEqual({ watch: { sessionId: "a", running: true, from: 1 }, step: "reset", target: null })
    const items = [user("old"), user("go"), created("t", ["CEL-4"])]
    expect(turnStep(start!.watch, { sessionId: "a", running: false }, items)).toMatchObject({
      step: "ended",
      target: { kind: "task", key: "CEL-4" },
    })
    expect(turnStep(idle, { sessionId: "a", running: false }, items)).toBeNull()
  })

  it("a send that failed or was stopped before its message landed makes nothing: the last turn's milestone isn't opened again", () => {
    const items = [user("make it"), milestone]
    const pending = turnStep(idle, { sessionId: "a", running: true }, items)!.watch
    expect(turnStep(pending, { sessionId: "a", running: false }, items)).toMatchObject({ step: "ended", target: null })
  })

  it("another thread starts afresh, running or not, and its turn ends with what it made", () => {
    const busy: TurnWatch = { sessionId: "a", running: true, from: 0 }
    const opened = turnStep(busy, { sessionId: "b", running: true }, [user("go")])
    expect(opened).toEqual({ watch: { sessionId: "b", running: true, from: 1 }, step: "reset", target: null })
    expect(turnStep(opened!.watch, { sessionId: "b", running: false }, [user("go"), doc])).toMatchObject({ step: "ended", target: { slug: "plan" } })
    expect(turnStep(busy, { sessionId: "b", running: false }, [])).toMatchObject({ step: "reset" })
  })
})

describe("paneRoute: where a milestone, page or task lives on the board", () => {
  it("routes each by its project's key", () => {
    expect(paneRoute(milestone.ref!)).toEqual({ to: "/$projectKey/milestones/$milestoneId", params: { projectKey: "CEL", milestoneId: "m1" } })
    expect(paneRoute({ kind: "doc", projectKey: "CEL", slug: "plan" })).toEqual({ to: "/$projectKey/pages/$slug", params: { projectKey: "CEL", slug: "plan" } })
    expect(paneRoute({ kind: "task", projectKey: "CEL", number: 7 })).toEqual({ to: "/$projectKey/$number", params: { projectKey: "CEL", number: "7" } })
  })
})
