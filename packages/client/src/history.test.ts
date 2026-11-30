import type { CelloEvent, EventBody, LegacyEventType } from "@cello/contract/events"
import type { BoardState } from "./sync/applyEvents.ts"
import { describe, expect, it } from "vitest"
import { decodeEvent } from "@cello/contract/events"
import { describeEvent } from "./history.ts"

const state = {
  seq: 1,
  actors: { me: { id: "me", kind: "human", name: "Lucas", client: null, color: "#000", createdAt: 1 } },
  workspaces: {},
  projects: {},
  statuses: {
    todo: { id: "todo", workspaceId: "w", name: "Todo", category: "unstarted", position: "a0", color: "#999", hidden: false, createdAt: 1, updatedAt: 1 },
    doing: { id: "doing", workspaceId: "w", name: "In Progress", category: "started", position: "a1", color: "#f2c94c", hidden: false, createdAt: 1, updatedAt: 1 },
  },
  labels: { bug: { id: "bug", workspaceId: "w", name: "Bug", color: "#f00", createdAt: 1, updatedAt: 1, archivedAt: null } },
  milestones: {
    m2: { id: "m2", projectId: "p", name: "M2", goal: "", targetDate: null, position: "a0", state: "open", closedAt: null, createdAt: 1, updatedAt: 1 },
    m3: { id: "m3", projectId: "p", name: "M3", goal: "", targetDate: null, position: "a1", state: "open", closedAt: null, createdAt: 1, updatedAt: 1 },
  },
  tasks: {},
} as unknown as BoardState

const ev = (body: EventBody, actorId = "me"): CelloEvent =>
  ({ seq: 1, ts: 1, commandId: "c", actorId, source: null, workspaceId: "w", projectId: "p", schemaVersion: 1, ...body }) as CelloEvent

describe("describeEvent", () => {
  it("says who did what in plain words", () => {
    expect(describeEvent(ev({ type: "task.created", task: {} as never }), state)).toBe("Lucas created the task")
    expect(
      describeEvent(ev({ type: "task.moved", id: "t", from: { statusId: "todo", position: "a" }, to: { statusId: "doing", position: "b" }, version: 2, task: {} as never }), state),
    ).toBe("Lucas moved it from Todo to In Progress")
    expect(
      describeEvent(ev({ type: "task.moved", id: "t", from: { statusId: "todo", position: "a" }, to: { statusId: "todo", position: "b" }, version: 2, task: {} as never }), state),
    ).toBe("Lucas reordered it in Todo")
    expect(describeEvent(ev({ type: "task.updated", id: "t", before: { title: "a" }, after: { title: "b", priority: 2 }, version: 2 }), state)).toBe(
      "Lucas changed the title and priority",
    )
    expect(describeEvent(ev({ type: "task.labels_changed", id: "t", added: ["bug"], removed: [], version: 2 }), state)).toBe("Lucas added Bug")
    expect(describeEvent(ev({ type: "comment.added", comment: {} as never }, "ghost"), state)).toBe("Someone commented")
  })

  it("says what became of a task's milestone, and of the labels the migration turned into one (CEL-113)", () => {
    const changed = (before: string | null, after: string | null, fromLabels?: ReadonlyArray<string>) =>
      describeEvent(ev({ type: "task.milestone_changed", id: "t", version: 2, before, after, ...(fromLabels ? { fromLabels } : {}) }), state)
    expect(changed(null, "m3")).toBe("Lucas put it in M3")
    expect(changed("m2", "m3")).toBe("Lucas moved it from M2 to M3")
    expect(changed("m3", null)).toBe("Lucas took it out of M3")
    expect(changed(null, "gone")).toBe("Lucas put it in a milestone")
    // Without the names (`cello task get` has none from an old server), still a line.
    expect(describeEvent(ev({ type: "task.milestone_changed", id: "t", version: 2, before: null, after: "m3" }), { ...state, milestones: undefined } as never)).toBe(
      "Lucas put it in a milestone",
    )
    expect(changed(null, "m3", ["M3"])).toBe("Cello turned its M3 label into the milestone M3")
    expect(changed(null, "m3", ["M3", "M2"])).toBe("Cello turned its M3 label into the milestone M3 (it also had M2; a task is in one milestone, so the later one)")
    expect(describeEvent(ev({ type: "milestone.created", milestone: state.milestones["m3"]! }), state)).toBe("Lucas created the milestone M3")
    expect(describeEvent(ev({ type: "milestone.closed", id: "m3" }), state)).toBe("Lucas closed M3")
    expect(describeEvent(ev({ type: "milestone.reopened", id: "m3" }), state)).toBe("Lucas reopened M3")
    expect(describeEvent(ev({ type: "milestone.updated", id: "m3", before: {}, after: { goal: "x", targetDate: null } }), state)).toBe("Lucas changed M3's goal and target date")
  })

  it("says which testing-profile fields changed, were unset or confirmed (CEL-89)", () => {
    const field = (name: string, value: string) => ({ field: name, value, source: "agent" as const, updatedAt: 1, actorId: "me" })
    const changed = (changes: ReadonlyArray<{ field: string; before: ReturnType<typeof field> | null; after: ReturnType<typeof field> | null }>) =>
      describeEvent(ev({ type: "profile.changed", project: "p", changes }), state)
    expect(changed([{ field: "unit", before: null, after: field("unit", "bun run test") }])).toBe("Lucas set the testing profile's unit to `bun run test`")
    expect(changed([{ field: "unit", before: field("unit", "a"), after: null }])).toBe("Lucas unset the testing profile's unit")
    expect(changed([{ field: "unit", before: field("unit", "a"), after: field("unit", "a") }])).toBe("Lucas confirmed the testing profile's unit")
    expect(changed([
      { field: "install", before: null, after: field("install", "bun install") },
      { field: "unit", before: field("unit", "a"), after: null },
    ])).toBe("Lucas changed the testing profile: set install, unset unit")
  })

  it("says which emoji a reaction was (CEL-77)", () => {
    const reaction = { id: "x", commentId: "c", taskId: "t", emoji: "👍", actorId: "me", createdAt: 1 }
    expect(describeEvent(ev({ type: "reaction.added", reaction }), state)).toBe("Lucas reacted 👍 to a comment")
    expect(describeEvent(ev({ type: "reaction.removed", reaction }), state)).toBe("Lucas took back their 👍")
  })
})

// CEL-135: a task's history from a newer server can hold an event this build can't read.
describe("describeEvent: an event this build can't read", () => {
  it("says a change happened that this version can't show, whoever made it", () => {
    const unreadable = { type: "unreadable", seq: 6, ts: 1, sentType: "test.from-a-newer-build" } as const
    expect(describeEvent(unreadable, state)).toBe("A change this version of Cello can't show")
    expect(describeEvent(unreadable, state, "Claude Code")).toBe("A change this version of Cello can't show")
  })
})

// CEL-232: an agent's actor is named after its source, so its lines say the tool.
describe("describeEvent: an agent's change", () => {
  it("leads with the source the actor is named after, or the name the caller gives", () => {
    const agents = { ...state, actors: { ...state.actors, cc: { id: "cc", kind: "agent", name: "Claude Code · T3 Code", client: "Claude Code · T3 Code", color: "#111", createdAt: 1 } } } as BoardState
    expect(describeEvent(ev({ type: "comment.added", comment: {} as never }, "cc"), agents)).toBe("Claude Code · T3 Code commented")
    expect(describeEvent(ev({ type: "comment.added", comment: {} as never }, "cc"), agents, "Codex")).toBe("Codex commented")
  })
})

// Types Cello no longer writes (CEL-231/232/233) still decode, without their payload, and keep a plain line.
describe("describeEvent: an event Cello no longer writes", () => {
  const stored = (type: LegacyEventType, extra: Record<string, unknown> = {}) =>
    decodeEvent({ seq: 1, ts: 1, commandId: "c", actorId: "me", sessionId: "s1", agentId: "a1", model: "claude-opus-5-5", workspaceId: "w", projectId: "p", schemaVersion: 1, type, ...extra })

  it("an old claim, stage, packet, question, receipt or test run reads as a plain line", () => {
    expect(describeEvent(stored("task.claimed", { id: "t", version: 2, task: {} }), state)).toBe("Lucas claimed it")
    expect(describeEvent(stored("task.stage_changed", { id: "t", version: 3, before: null, after: "designing" }), state)).toBe("Lucas changed the stage")
    expect(describeEvent(stored("review.submitted"), state)).toBe("Lucas submitted a review")
    expect(describeEvent(stored("review.decided", { decision: "approved" }), state)).toBe("Lucas closed a review")
    expect(describeEvent(stored("ask.created"), state)).toBe("Lucas asked a question")
    expect(describeEvent(stored("comment.delivered"), state)).toBe("Lucas read a comment")
    expect(describeEvent(stored("tests.finished"), state)).toBe("Lucas ran tests")
    expect(describeEvent(stored("session.run_started"), state)).toBe("Lucas changed how Cello ran agents")
  })
})
