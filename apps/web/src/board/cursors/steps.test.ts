import type { Comment, Task } from "@cello/contract/entities"
import type { CelloEvent, EventBody } from "@cello/contract/events"
import { describe, expect, it } from "vitest"
import { changeOf, excerpt } from "./steps.ts"

const task = (id: string): Task => ({
  id,
  projectId: "p1",
  number: 1,
  key: "CEL-1",
  title: `Task ${id}`,
  description: "",
  statusId: "todo",
  priority: 0,
  position: "a0",
  dueDate: null,
  parentId: null,
  labelIds: [],
  createdByActorId: "codex",
  updatedByActorId: null,
  commentCount: 0,
  lastCommentAt: null,
  version: 2,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
})

const comment = (body: string): Comment => ({ id: "c1", taskId: "t1", body, actorId: "codex", createdAt: 1, updatedAt: 1, deletedAt: null })

/** An event from the Codex agent in project p1, unless overridden. */
const ev = (body: EventBody, envelope: Partial<CelloEvent> = {}): CelloEvent =>
  ({
    seq: 1,
    ts: 1,
    commandId: "cmd",
    actorId: "codex",
    source: "Codex",
    workspaceId: "w1",
    projectId: "p1",
    schemaVersion: 1,
    ...body,
    ...envelope,
  }) as CelloEvent

/** The board's agents: one actor per source (CEL-232). */
const agents = (actorId: string) => actorId === "codex" || actorId === "claude-t3"

describe("changeOf", () => {
  it("shows nothing for the human's own changes, from this tab or another", () => {
    expect(changeOf(ev({ type: "task.created", task: task("t1") }, { actorId: "human", source: "You" }), "p1", agents)).toBeNull()
  })

  it("gives each source one cursor: its lane is the source's agent actor, so threads from one tool share it (CEL-232)", () => {
    expect(changeOf(ev({ type: "task.created", task: task("t1") }), "p1", agents)).toMatchObject({ lane: "codex" })
    expect(changeOf(ev({ type: "task.created", task: task("t2") }, { actorId: "claude-t3", source: "Claude Code · T3 Code" }), "p1", agents)).toMatchObject({ lane: "claude-t3" })
  })

  it("shows nothing for another project's changes", () => {
    expect(changeOf(ev({ type: "task.created", task: task("t1") }, { projectId: "p2" }), "p1", agents)).toBeNull()
  })

  it("names the kind of change and the card", () => {
    const moved = ev({ type: "task.moved", id: "t1", from: { statusId: "todo", position: "a0" }, to: { statusId: "done", position: "a0" }, version: 2, task: task("t1") })
    expect(changeOf(moved, "p1", agents)).toEqual({ lane: "codex", actorId: "codex", card: "t1", kind: "move", note: null })
    expect(changeOf(ev({ type: "task.created", task: task("t2") }), "p1", agents)).toMatchObject({ card: "t2", kind: "create" })
    expect(changeOf(ev({ type: "task.updated", id: "t1", before: { title: "Old" }, after: { title: "New" }, version: 3 }), "p1", agents)).toMatchObject({
      kind: "title",
    })
    expect(changeOf(ev({ type: "task.updated", id: "t1", before: { priority: 0 }, after: { priority: 2 }, version: 3 }), "p1", agents)).toMatchObject({
      kind: "field",
    })
    expect(changeOf(ev({ type: "task.labels_changed", id: "t1", added: ["l1"], removed: [], version: 3 }), "p1", agents)).toMatchObject({ kind: "field" })
  })

  it("a comment pops a bubble with the start of its text", () => {
    expect(changeOf(ev({ type: "comment.added", comment: comment("Done: the queue plays in order.\n\nDetails below") }), "p1", agents)).toEqual({
      lane: "codex",
      actorId: "codex",
      card: "t1",
      kind: "comment",
      note: "Done: the queue plays in order.",
    })
  })

  it("a comment that is only a screenshot says so in its bubble (CEL-73)", () => {
    const shot = { ...comment(""), attachments: [{ id: "f1", taskId: "t1", kind: "image" as const, name: "a.png", url: null, caption: "", mime: "image/png", bytes: 1, hasPoster: false, actorId: "human", createdAt: 1, deletedAt: null }] }
    expect(changeOf(ev({ type: "comment.added", comment: shot }), "p1", agents)?.note).toBe("(screenshot)")
  })

  it("ignores events the board doesn't animate", () => {
    expect(changeOf(ev({ type: "task.archived", id: "t1", version: 3 }), "p1", agents)).toBeNull()
    expect(changeOf(ev({ type: "label.archived", id: "l1" }), "p1", agents)).toBeNull()
  })
})

describe("excerpt", () => {
  it("keeps the first line, without markdown marks, cut at a word near 60 characters", () => {
    expect(excerpt("**Shipped** the `queue`")).toBe("Shipped the queue")
    expect(excerpt("# Title\nbody")).toBe("Title")
    expect(excerpt("word ".repeat(30))).toBe(`${"word ".repeat(12).trim()}…`)
    expect(excerpt("\n\n  \nSecond")).toBe("Second")
  })
})
