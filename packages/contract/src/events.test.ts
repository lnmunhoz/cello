import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { CelloEvent, decodeEvent, LEGACY_EVENT_TYPES, StreamedEvent, UnknownSchemaVersion } from "./events.ts"

const envelope = {
  seq: 7,
  ts: 1_700_000_000_000,
  commandId: "cmd-1",
  actorId: "actor-1",
  source: null,
  workspaceId: "ws-1",
  projectId: "p-1",
}

describe("decodeEvent", () => {
  it("decodes a v1 event", () => {
    const event = decodeEvent({
      ...envelope,
      schemaVersion: 1,
      type: "task.updated",
      id: "t-1",
      before: { title: "Old" },
      after: { title: "New" },
      version: 2,
    })
    expect(event.type).toBe("task.updated")
    if (event.type === "task.updated") expect(event.after.title).toBe("New")
  })

  it("reads a task stored before CEL-5/35 with no last change as null, and ignores the claim and session fields older builds stored", () => {
    const task = {
      id: "t-1", projectId: "p-1", number: 1, key: "CEL-1", title: "Old", description: "", statusId: "s-1", priority: 0,
      position: "a0", dueDate: null, parentId: null, labelIds: [], assigneeActorId: null, assigneeSessionId: null,
      createdByActorId: "actor-1", createdBySessionId: null, version: 1, createdAt: 1, updatedAt: 1, archivedAt: null,
    }
    const event = decodeEvent({ ...envelope, schemaVersion: 1, type: "task.created", task })
    if (event.type !== "task.created") throw new Error(event.type)
    expect(event.task).toMatchObject({ updatedByActorId: null, commentCount: 0, lastCommentAt: null })
    for (const field of ["assigneeActorId", "assigneeSessionId", "createdBySessionId", "stage"]) expect(event.task).not.toHaveProperty(field)
  })

  it("leaves a task stored before milestones (CEL-113) without one, and decodes the milestone events", () => {
    const task = {
      id: "t-1", projectId: "p-1", number: 1, key: "CEL-1", title: "Old", description: "", statusId: "s-1", priority: 0,
      position: "a0", dueDate: null, parentId: null, labelIds: [], assigneeActorId: null, assigneeSessionId: null,
      createdByActorId: "actor-1", createdBySessionId: null, version: 1, createdAt: 1, updatedAt: 1, archivedAt: null,
    }
    const created = decodeEvent({ ...envelope, schemaVersion: 1, type: "task.created", task })
    expect(created.type === "task.created" && created.task.milestoneId).toBeUndefined()
    const milestone = { id: "m-1", projectId: "p-1", name: "M3", goal: "", targetDate: "2026-12-01", position: "a0", state: "open", closedAt: null, createdAt: 1, updatedAt: 1 }
    expect(decodeEvent({ ...envelope, schemaVersion: 1, type: "milestone.created", milestone }).type).toBe("milestone.created")
    const updated = decodeEvent({ ...envelope, schemaVersion: 1, type: "milestone.updated", id: "m-1", before: { targetDate: null }, after: { targetDate: "2026-12-01" } })
    expect(updated.type === "milestone.updated" && updated.after).toEqual({ targetDate: "2026-12-01" })
    const changed = decodeEvent({ ...envelope, schemaVersion: 1, type: "task.milestone_changed", id: "t-1", version: 2, before: null, after: "m-1", fromLabels: ["M3", "M2"] })
    expect(changed.type === "task.milestone_changed" && changed.fromLabels).toEqual(["M3", "M2"])
    expect(() => decodeEvent({ ...envelope, schemaVersion: 1, type: "milestone.created", milestone: { ...milestone, state: "done" } })).toThrow()
  })

  it("comment edits and deletes name their task; ones stored before they did still decode", () => {
    const edited = decodeEvent({ ...envelope, schemaVersion: 1, type: "comment.edited", id: "c-1", taskId: "t-1", before: { body: "a" }, after: { body: "b" } })
    expect(edited.type === "comment.edited" && edited.taskId).toBe("t-1")
    const old = decodeEvent({ ...envelope, schemaVersion: 1, type: "comment.deleted", id: "c-1" })
    expect(old.type === "comment.deleted" && old.taskId).toBeUndefined()
  })

  it("reads a label stored before CEL-52 as in no group, and decodes a group change; an unknown group is refused", () => {
    const label = { id: "l-1", workspaceId: "ws-1", name: "bug", color: "#EF4444", createdAt: 1, updatedAt: 1, archivedAt: null }
    const created = decodeEvent({ ...envelope, schemaVersion: 1, type: "label.created", label })
    expect(created.type === "label.created" && created.label.group).toBe("none")
    const moved = decodeEvent({ ...envelope, schemaVersion: 1, type: "label.updated", id: "l-1", before: { group: "none" }, after: { group: "kind" } })
    expect(moved.type === "label.updated" && moved.after.group).toBe("kind")
    expect(() =>
      decodeEvent({ ...envelope, schemaVersion: 1, type: "label.updated", id: "l-1", before: { group: "none" }, after: { group: "theme" } })
    ).toThrow()
  })

  it("reads a label stored before CEL-80 as in no project, and keeps the project of one stored after", () => {
    const label = { id: "l-1", workspaceId: "ws-1", name: "bug", color: "#EF4444", group: "kind", createdAt: 1, updatedAt: 1, archivedAt: null }
    const old = decodeEvent({ ...envelope, schemaVersion: 1, type: "label.created", label })
    expect(old.type === "label.created" && old.label.projectId).toBe("")
    const now = decodeEvent({ ...envelope, schemaVersion: 1, type: "label.created", label: { ...label, projectId: "p-1" } })
    expect(now.type === "label.created" && now.label.projectId).toBe("p-1")
  })

  it("decodes document events, which carry the document without its body", () => {
    const document = {
      id: "d-1",
      workspaceId: "ws-1",
      projectId: "p-1",
      kind: "page",
      slug: "billing-audit",
      title: "Billing audit",
      summary: "What we found",
      version: 2,
      tasks: [{ id: "t-1", key: "CEL-12" }],
      createdByActorId: "actor-1",
      createdBySessionId: null,
      updatedByActorId: "actor-1",
      updatedBySessionId: null,
      updatedBy: { name: "Claude Code", color: "#7C3AED", session: "2fd0505c" },
      createdAt: 1,
      updatedAt: 2,
      archivedAt: null,
    }
    const updated = decodeEvent({ ...envelope, schemaVersion: 1, type: "document.updated", id: "d-1", version: 2, document })
    expect(updated.type === "document.updated" && updated.document.tasks[0]?.key).toBe("CEL-12")
    expect(decodeEvent({ ...envelope, schemaVersion: 1, type: "document.archived", id: "d-1" }).type).toBe("document.archived")
    expect(() => decodeEvent({ ...envelope, schemaVersion: 1, type: "document.published", document: { ...document, kind: "memo" } })).toThrow()
  })

  it("fails loudly on an unknown schema version", () => {
    expect(() => decodeEvent({ ...envelope, schemaVersion: 99, type: "task.archived", id: "t-1", version: 3 })).toThrow(
      UnknownSchemaVersion,
    )
  })

  // CEL-231 removed waking and orchestrate mode; their rows stay in the events table and must still load.
  it("decodes an event of a type Cello no longer writes, dropping its payload", () => {
    const event = decodeEvent({
      ...envelope, schemaVersion: 1, type: "session.not_woken", session: "s-1", taskId: "t-1", why: "comment", reason: "disabled",
    })
    expect(event).toEqual({ ...envelope, schemaVersion: 1, type: "session.not_woken" })
    for (const type of LEGACY_EVENT_TYPES) expect(decodeEvent({ ...envelope, schemaVersion: 1, type }).type).toBe(type)
  })

  // CEL-232/233 removed claims, stages, review packets, questions, the inbox, sessions and test runs. Their rows
  // stay too, and the session, subagent and model fields every older event carried are no longer read.
  it("decodes claims, packets, questions and test runs older builds wrote as their envelope, and drops the old session fields", () => {
    const old = { ...envelope, sessionId: "s-1", agentId: "a-1", model: "claude-opus", effort: "high", schemaVersion: 1 }
    for (const [type, payload] of [
      ["task.claimed", { id: "t-1", version: 2, task: { id: "t-1" } }],
      ["task.stage_changed", { id: "t-1", version: 3, before: null, after: "review" }],
      ["review.submitted", { review: { id: "r-1", taskId: "t-1" } }],
      ["ask.answered", { ask: { id: "k-1" } }],
      ["tests.finished", { taskId: "t-1", run: { label: "unit" } }],
      ["comment.delivered", { commentId: "c-1" }],
      ["session.seen", { session: { id: "s-1" } }],
    ] as const) {
      expect(decodeEvent({ ...old, type, ...payload })).toEqual({ ...envelope, schemaVersion: 1, type })
    }
    const archived = decodeEvent({ ...old, type: "task.archived", id: "t-1", version: 3 })
    expect(archived).toEqual({ ...envelope, schemaVersion: 1, type: "task.archived", id: "t-1", version: 3 })
    // A new event says where it came from.
    expect(decodeEvent({ ...envelope, source: "Claude Code · T3 Code", schemaVersion: 1, type: "task.archived", id: "t-1", version: 3 }))
      .toMatchObject({ source: "Claude Code · T3 Code" })
  })

  it("rejects a payload that doesn't match its type", () => {
    expect(() => decodeEvent({ ...envelope, schemaVersion: 1, type: "task.archived" })).toThrow()
  })
})

// What `events.subscribe` streams (CEL-131): a client running an older build must skip an event a newer
// server writes instead of failing its stream on it.
describe("StreamedEvent", () => {
  const decode = Schema.decodeUnknownSync(StreamedEvent)
  const archived = { ...envelope, schemaVersion: 1, type: "task.archived", id: "t-1", version: 3 }

  it("decodes an event this build knows as itself", () => {
    expect(decode(archived)).toEqual(Schema.decodeUnknownSync(CelloEvent)(archived))
  })

  // Its time too, when it has one: a task's history shows when the change it can't read happened (CEL-135).
  const unreadable = (sentType: string) => ({ type: "unreadable", seq: 7, ts: envelope.ts, sentType })

  it("reads an event of a type this build doesn't know as unreadable, keeping its seq, time and type", () => {
    expect(decode({ ...envelope, schemaVersion: 1, type: "test.from-a-newer-build", note: "only a newer build reads this" }))
      .toEqual(unreadable("test.from-a-newer-build"))
  })

  it("reads a known type in a shape this build can't read, or a newer schema version, as unreadable too", () => {
    expect(decode({ ...envelope, schemaVersion: 1, type: "task.archived" })).toEqual(unreadable("task.archived"))
    expect(decode({ ...archived, schemaVersion: 2 })).toEqual(unreadable("task.archived"))
  })

  it("needs only a seq and a type to skip past: an event without a time is still unreadable, not a failure", () => {
    expect(decode({ seq: 7, type: "test.from-a-newer-build" })).toEqual({ type: "unreadable", seq: 7, sentType: "test.from-a-newer-build" })
  })

  it("still refuses something that isn't an event at all: without a seq there is nothing to skip past", () => {
    expect(() => decode({ type: "task.archived" })).toThrow()
  })

  it("sends a known event exactly as before, so older clients see no change on the wire", () => {
    const event = Schema.decodeUnknownSync(CelloEvent)(archived)
    expect(Schema.encodeSync(StreamedEvent)(event)).toEqual(Schema.encodeSync(CelloEvent)(event))
  })
})
