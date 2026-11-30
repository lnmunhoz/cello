import { describe, expect, it } from "vitest"
import { isActivity, MIGRATION_COMMAND_PREFIX } from "./activity.ts"

const IN = [
  "task.created",
  "task.updated",
  "task.labels_changed",
  "task.milestone_changed",
  "task.archived",
  "task.unarchived",
  "comment.added",
  "document.published",
  "milestone.created",
  "milestone.closed",
  "milestone.reopened",
  "status.created",
  "status.deleted",
]

const OUT = [
  "workspace.created",
  "workspace.updated",
  "project.created",
  "project.updated",
  "project.archived",
  "status.updated",
  "label.created",
  "label.updated",
  "label.archived",
  "milestone.updated",
  "comment.edited",
  "comment.deleted",
  "reaction.added",
  "reaction.removed",
  "document.updated",
  "document.archived",
  "build.recorded",
  // Types Cello no longer writes.
  "task.claimed",
  "task.stage_changed",
  "review.submitted",
  "ask.created",
  "session.seen",
  "profile.changed",
  "unreadable",
]

describe("isActivity", () => {
  it("takes every event type that's activity, and none of the others", () => {
    for (const type of IN) expect([type, isActivity({ type, commandId: "c" })]).toEqual([type, true])
    for (const type of OUT) expect([type, isActivity({ type, commandId: "c" })]).toEqual([type, false])
  })

  it("takes a move to another column, but not a reorder within one", () => {
    expect(isActivity({ type: "task.moved", commandId: "c", from: { statusId: "todo" }, to: { statusId: "doing" } })).toBe(true)
    expect(isActivity({ type: "task.moved", commandId: "c", from: { statusId: "todo" }, to: { statusId: "todo" } })).toBe(false)
  })

  it("leaves out what a migration wrote", () => {
    expect(isActivity({ type: "task.milestone_changed", commandId: `${MIGRATION_COMMAND_PREFIX}0024_milestones` })).toBe(false)
  })
})
