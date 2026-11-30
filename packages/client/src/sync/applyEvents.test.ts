import { type CelloEvent, type EventBody, LEGACY_EVENT_TYPES } from "@cello/contract/events"
import type { DocumentSummary, Snapshot, Status, Task } from "@cello/contract/entities"
import { describe, expect, it } from "vitest"
import { applyEvents, fromSnapshot } from "./applyEvents.ts"

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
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
  createdByActorId: "me",
  updatedByActorId: null,
  commentCount: 0, lastCommentAt: null,
  version: 1,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  ...overrides,
})

const snapshot = (tasks: Task[], seq = 10): Snapshot => ({
  seq,
  actors: [],
  workspaces: [],
  projects: [],
  statuses: [],
  labels: [],
  tasks,
  documents: [],
})

const ev = (seq: number, body: EventBody): CelloEvent =>
  ({
    seq,
    ts: seq,
    commandId: `c${seq}`,
    actorId: "me",
    workspaceId: "w1",
    projectId: "p1",
    schemaVersion: 1,
    ...body,
  }) as CelloEvent

describe("applyEvents: custom columns (CEL-234)", () => {
  const column = (id: string, overrides: Partial<Status> = {}): Status => ({
    id, workspaceId: "w1", name: id, category: "started", position: "a0", color: "#000000", hidden: false, createdAt: 1, updatedAt: 1, deletedAt: null, ...overrides,
  })

  it("adds a created column, changes a kind, and keeps a deleted column's row with deletedAt set", () => {
    const state = fromSnapshot({ ...snapshot([]), statuses: [column("todo", { category: "unstarted" })] })
    const review = column("review", { position: "a1" })
    const next = applyEvents(state, [
      ev(11, { type: "status.created", status: review }),
      ev(12, { type: "status.updated", id: "todo", before: { category: "unstarted" }, after: { category: "backlog" } }),
      ev(13, { type: "status.deleted", id: "review", movedTo: null }),
    ])
    expect(next.statuses["todo"]).toMatchObject({ category: "backlog", updatedAt: 12 })
    expect(next.statuses["review"]).toEqual({ ...review, deletedAt: 13, updatedAt: 13 })
  })
})

describe("applyEvents", () => {
  it("keeps milestones (CEL-113): created, edited, closed and reopened; a task's milestone changes with its version", () => {
    const m3 = { id: "m3", projectId: "p1", name: "M3", goal: "", targetDate: null, position: "a0", state: "open" as const, closedAt: null, createdAt: 1, updatedAt: 1 }
    const state = fromSnapshot({ ...snapshot([task("t1")]), milestones: [m3] })
    expect(state.milestones["m3"]).toEqual(m3)
    const m4 = { ...m3, id: "m4", name: "M4", position: "a1" }
    let next = applyEvents(state, [
      ev(11, { type: "milestone.created", milestone: m4 }),
      ev(12, { type: "milestone.updated", id: "m3", before: { goal: "" }, after: { goal: "Watching agents", targetDate: "2026-12-01" } }),
      ev(13, { type: "task.milestone_changed", id: "t1", version: 2, before: null, after: "m3" }),
    ])
    expect(next.milestones["m4"]).toEqual(m4)
    expect(next.milestones["m3"]).toMatchObject({ goal: "Watching agents", targetDate: "2026-12-01", updatedAt: 12 })
    expect(next.tasks["t1"]).toMatchObject({ milestoneId: "m3", version: 2, updatedAt: 13, updatedByActorId: "me" })
    next = applyEvents(next, [ev(14, { type: "milestone.closed", id: "m3" })])
    expect(next.milestones["m3"]).toMatchObject({ state: "closed", closedAt: 14 })
    next = applyEvents(next, [ev(15, { type: "milestone.reopened", id: "m3" }), ev(16, { type: "task.milestone_changed", id: "t1", version: 3, before: "m3", after: null })])
    expect(next.milestones["m3"]).toMatchObject({ state: "open", closedAt: null })
    expect(next.tasks["t1"]!.milestoneId).toBeNull()
    // A snapshot from a server before milestones has none.
    expect(fromSnapshot(snapshot([])).milestones).toEqual({})
  })

  it("ignores events at or below the state's seq", () => {
    const state = fromSnapshot(snapshot([task("t1")], 10))
    const next = applyEvents(state, [ev(9, { type: "task.created", task: task("old") }), ev(10, { type: "task.archived", id: "t1", version: 2 })])
    expect(next).toBe(state)
  })

  it("applies events after the seq and advances it", () => {
    const state = fromSnapshot(snapshot([], 10))
    const next = applyEvents(state, [ev(11, { type: "task.created", task: task("t1") })])
    expect(next.seq).toBe(11)
    expect(next.tasks["t1"]?.title).toBe("Task t1")
  })

  it("keeps unchanged rows as the same objects", () => {
    const state = fromSnapshot(snapshot([task("t1"), task("t2")]))
    const next = applyEvents(state, [ev(11, { type: "task.updated", id: "t2", before: { title: "Task t2" }, after: { title: "Renamed" }, version: 2 })])
    expect(next.tasks["t1"]).toBe(state.tasks["t1"])
    expect(next.tasks["t2"]).not.toBe(state.tasks["t2"])
    expect(next.tasks["t2"]?.title).toBe("Renamed")
    expect(next.tasks["t2"]?.version).toBe(2)
    expect(next.projects).toBe(state.projects)
  })

  it("applies a batch in order", () => {
    const state = fromSnapshot(snapshot([]))
    const moved = task("t1", { statusId: "done", position: "b0", version: 2 })
    const next = applyEvents(state, [
      ev(11, { type: "task.created", task: task("t1") }),
      ev(12, { type: "task.moved", id: "t1", from: { statusId: "todo", position: "a0" }, to: { statusId: "done", position: "b0" }, version: 2, task: moved }),
      ev(13, { type: "task.labels_changed", id: "t1", added: ["bug"], removed: [], version: 3 }),
    ])
    expect(next.seq).toBe(13)
    expect(next.tasks["t1"]).toMatchObject({ statusId: "done", position: "b0", labelIds: ["bug"], version: 3 })
  })

  it("archives and unarchives tasks", () => {
    const state = fromSnapshot(snapshot([task("t1")]))
    const archived = applyEvents(state, [ev(11, { type: "task.archived", id: "t1", version: 2 })])
    expect(archived.tasks["t1"]?.archivedAt).not.toBeNull()
    const back = applyEvents(archived, [ev(12, { type: "task.unarchived", id: "t1", version: 3 })])
    expect(back.tasks["t1"]?.archivedAt).toBeNull()
  })
})

describe("applyEvents: documents", () => {
  const doc = (id: string, version: number, extra: Partial<DocumentSummary> = {}): DocumentSummary => ({
    id, workspaceId: "w1", projectId: "p1", kind: "page", slug: id, title: `Page ${id}`, summary: "", version, tasks: [],
    createdByActorId: "a1", updatedByActorId: "a1", updatedBy: { name: "Claude Code", color: "#7C3AED" }, createdAt: 1, updatedAt: 1, archivedAt: null, ...extra,
  })

  it("published and updated documents replace the summary; archived ones keep it with archivedAt", () => {
    const state = fromSnapshot({ ...snapshot([]), documents: [doc("d0", 1)] })
    const next = applyEvents(state, [
      ev(11, { type: "document.published", document: doc("d1", 1) }),
      ev(12, { type: "document.updated", id: "d1", version: 2, document: doc("d1", 2, { tasks: [{ id: "t1", key: "CEL-1" }] }) }),
      ev(13, { type: "document.archived", id: "d0" }),
    ])
    expect(next.documents["d1"]).toMatchObject({ version: 2, tasks: [{ id: "t1", key: "CEL-1" }] })
    expect(next.documents["d0"]).toMatchObject({ version: 1, archivedAt: 13 })
    expect(next.tasks).toBe(state.tasks)
  })
})

describe("applyEvents: last change and sources (CEL-5, CEL-232)", () => {
  const agent = (seq: number, body: EventBody): CelloEvent => ({ ...ev(seq, body), actorId: "claude", source: "Claude Code · T3 Code" }) as CelloEvent

  it("every task change records its author as the last change", () => {
    const state = fromSnapshot(snapshot([task("t1")]))
    const next = applyEvents(state, [
      agent(11, { type: "task.updated", id: "t1", before: { title: "Task t1" }, after: { title: "New" }, version: 2 }),
    ])
    expect(next.tasks["t1"]).toMatchObject({ updatedByActorId: "claude" })
    const back = applyEvents(next, [ev(12, { type: "task.labels_changed", id: "t1", added: ["bug"], removed: [], version: 3 })])
    expect(back.tasks["t1"]).toMatchObject({ updatedByActorId: "me" })
  })

  it("a source the board doesn't know yet brings its actor in, named after the source; a known actor stays as it is", () => {
    const next = applyEvents(fromSnapshot(snapshot([task("t1")])), [agent(11, { type: "task.updated", id: "t1", before: {}, after: { title: "New" }, version: 2 })])
    expect(next.actors["claude"]).toMatchObject({ id: "claude", kind: "agent", name: "Claude Code · T3 Code", client: "Claude Code · T3 Code" })
    const known = { id: "claude", kind: "agent" as const, name: "Claude Code", client: "Claude Code", color: "#000", createdAt: 1 }
    const kept = applyEvents(fromSnapshot({ ...snapshot([task("t1")]), actors: [known] }), [agent(11, { type: "task.archived", id: "t1", version: 2 })])
    expect(kept.actors["claude"]).toEqual(known)
    // The human's events carry no source and bring in no one.
    expect(applyEvents(fromSnapshot(snapshot([task("t1")])), [ev(11, { type: "task.archived", id: "t1", version: 2 })]).actors).toEqual({})
  })

  const comment = (id: string, at: number) => ({
    id, taskId: "t1", body: "Hi", actorId: "claude", createdAt: at, updatedAt: at, deletedAt: null,
  })

  it("a comment is activity on its task: counted, its time is the last change, by the commenter, with the server's new version", () => {
    const state = fromSnapshot(snapshot([task("t1", { version: 3 })]))
    const added = applyEvents(state, [agent(11, { type: "comment.added", comment: comment("c1", 11) })])
    expect(added.tasks["t1"]).toMatchObject({
      commentCount: 1, lastCommentAt: 11, updatedAt: 11, updatedByActorId: "claude", version: 4,
    })
    const edited = applyEvents(added, [ev(12, { type: "comment.edited", id: "c1", taskId: "t1", before: { body: "Hi" }, after: { body: "Hello" } })])
    expect(edited.tasks["t1"]).toMatchObject({ commentCount: 1, lastCommentAt: 12, updatedAt: 12, updatedByActorId: "me", version: 5 })
  })

  it("deleting a comment drops the count, takes the latest remaining comment's time from the event, and is a change", () => {
    const state = fromSnapshot(snapshot([task("t1", { commentCount: 2, lastCommentAt: 9, updatedAt: 9, version: 3 })]))
    const deleted = applyEvents(state, [ev(12, { type: "comment.deleted", id: "c2", taskId: "t1", lastCommentAt: 5 })])
    expect(deleted.tasks["t1"]).toMatchObject({ commentCount: 1, lastCommentAt: 5, updatedAt: 12, updatedByActorId: "me", version: 4 })
    // Deleting the only one leaves none.
    const none = applyEvents(deleted, [ev(13, { type: "comment.deleted", id: "c1", taskId: "t1", lastCommentAt: null })])
    expect(none.tasks["t1"]).toMatchObject({ commentCount: 0, lastCommentAt: null, updatedAt: 13, version: 5 })
  })

  it("an edit or delete stored before it named its task changes no task", () => {
    const state = fromSnapshot(snapshot([task("t1")]))
    const next = applyEvents(state, [ev(12, { type: "comment.deleted", id: "c1" })])
    expect(next.tasks).toBe(state.tasks)
  })
})

describe("events Cello no longer writes (CEL-231/232/233)", () => {
  it("an old claim, stage, packet, question, session or test run event changes nothing on the board", () => {
    const state = fromSnapshot(snapshot([task("t1")]))
    for (const type of LEGACY_EVENT_TYPES) {
      const old = { seq: 11, ts: 11_000, commandId: "c", actorId: "a", workspaceId: "w", projectId: "p1", schemaVersion: 1, type } as CelloEvent
      expect(applyEvents(state, [old])).toEqual({ ...state, seq: 11 })
    }
  })
})
