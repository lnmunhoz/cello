import type { CelloEvent, EventBody, LegacyEventType } from "@cello/contract/events"
import type { BoardState } from "./sync/applyEvents.ts"
import { describe, expect, it } from "vitest"
import { decodeEvent } from "@cello/contract/events"
import { changeOf, describeEvent } from "./history.ts"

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
    // CEL-234: a move made by deleting its column says so.
    expect(
      describeEvent(ev({ type: "task.moved", id: "t", from: { statusId: "doing", position: "a" }, to: { statusId: "todo", position: "b" }, version: 2, task: {} as never, because: "status.deleted" }), state),
    ).toBe("Lucas moved it from In Progress to Todo when In Progress was deleted")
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

  it("says which emoji a reaction was (CEL-77)", () => {
    const reaction = { id: "x", commentId: "c", taskId: "t", emoji: "👍", actorId: "me", createdAt: 1 }
    expect(describeEvent(ev({ type: "reaction.added", reaction }), state)).toBe("Lucas reacted 👍 to a comment")
    expect(describeEvent(ev({ type: "reaction.removed", reaction }), state)).toBe("Lucas took back their 👍")
  })
})

// CEL-45: the Activity tab says what changed without who, and column changes have their own words.
describe("changeOf", () => {
  it("is describeEvent's phrase without who did it", () => {
    expect(changeOf(ev({ type: "task.moved", id: "t", from: { statusId: "todo", position: "a" }, to: { statusId: "doing", position: "b" }, version: 2, task: {} as never }), state)).toBe(
      "moved it from Todo to In Progress",
    )
    expect(changeOf(ev({ type: "comment.added", comment: {} as never }), state)).toBe("commented")
  })

  it("names a column, milestone or page it created by its name now, and by the name it had once it's gone", () => {
    const renamed = { ...state.statuses["doing"]!, name: "Doing" }
    expect(changeOf(ev({ type: "status.created", status: renamed }), state)).toBe("added the column In Progress")
    expect(changeOf(ev({ type: "status.created", status: { ...renamed, id: "gone" } }), state)).toBe("added the column Doing")
    expect(changeOf(ev({ type: "milestone.created", milestone: { ...state.milestones["m3"]!, name: "Third" } }), state)).toBe("created the milestone M3")
    expect(changeOf(ev({ type: "milestone.created", milestone: { ...state.milestones["m3"]!, id: "gone", name: "Third" } }), state)).toBe("created the milestone Third")
    const doc = { id: "d1", kind: "page", title: "Plan" } as never
    const documents = { d1: { id: "d1", kind: "page", title: "Sidebar plan" } } as never
    expect(changeOf(ev({ type: "document.published", document: doc }), { ...state, documents })).toBe("published the page “Sidebar plan”")
    expect(changeOf(ev({ type: "document.published", document: doc }), state)).toBe("published the page “Plan”")
    const respec = { d1: { id: "d1", kind: "spec", title: "Sidebar plan" } } as never
    expect(changeOf(ev({ type: "document.published", document: doc }), { ...state, documents: respec })).toBe("published the spec “Sidebar plan”")
  })

  it("names the column added, changed or deleted, and where a deleted one's tasks went", () => {
    const status = { ...state.statuses["doing"]!, id: "review", name: "Review" }
    expect(changeOf(ev({ type: "status.created", status }), state)).toBe("added the column Review")
    expect(describeEvent(ev({ type: "status.created", status }), state)).toBe("Lucas added the column Review")
    expect(changeOf(ev({ type: "status.deleted", id: "doing", movedTo: "todo" }), state)).toBe("deleted the column In Progress and moved its tasks to Todo")
    expect(changeOf(ev({ type: "status.deleted", id: "gone", movedTo: null }), state)).toBe("deleted a column")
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

// Types Cello no longer writes (CEL-231/232/233/235) still decode, without their payload, and keep a plain line.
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
    expect(describeEvent(stored("profile.changed", { project: "p", changes: [{ field: "unit", before: null, after: null }] }), state)).toBe(
      "Lucas changed the testing profile",
    )
  })
})
