// A project's activity (CEL-45) over a real in-memory database: what the query keeps and leaves out,
// how it pages, the workspace's column events, the actor filter, and that the SQL and `isActivity` agree.
import type { CelloEvent } from "@cello/contract/events"
import { isActivity, MIGRATION_COMMAND_PREFIX } from "@cello/domain/activity"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as CommentService from "../comment/CommentService.ts"
import * as DocumentService from "../document/DocumentService.ts"
import * as EventStore from "../events/EventStore.ts"
import * as LabelService from "../label/LabelService.ts"
import * as MilestoneService from "../milestone/MilestoneService.ts"
import * as ProjectService from "../project/ProjectService.ts"
import * as StatusService from "../status/StatusService.ts"
import * as TaskService from "../task/TaskService.ts"
import { cmd, setupProject } from "../testing/fixtures.ts"
import { asAgent, asHuman, services } from "../testing/TestLayers.ts"
import * as ActivityService from "./ActivityService.ts"

const run = <A, E>(effect: Effect.Effect<A, E, any>) => asHuman(effect).pipe(Effect.provide(services())) as Effect.Effect<A, E>

const list = (query: ActivityService.ActivityQuery) => Effect.flatMap(ActivityService.ActivityService, (s) => s.list(query))

const seqs = (events: ReadonlyArray<{ readonly seq: number }>) => events.map((e) => e.seq)
const types = (events: ReadonlyArray<{ readonly type: string }>) => events.map((e) => e.type)

/** Writes a raw events row, as an older build (or a broken one) left it. */
const rawRow = (row: { type: string; projectId: string | null; workspaceId: string; actorId: string; commandId?: string; payload: string; entityId?: string }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, schema_version, payload, created_at)
      VALUES (1, ${row.type}, ${row.type.slice(0, row.type.indexOf("."))}, ${row.entityId ?? "x"}, ${row.workspaceId}, ${row.projectId},
              ${row.commandId ?? cmd()}, ${row.actorId}, 1, ${row.payload}, 1)`
    return (yield* sql<{ seq: number }>`SELECT MAX(seq) AS seq FROM events`)[0]!.seq
  }).pipe(Effect.orDie)

describe("ActivityService.list", () => {
  it.effect("lists the project's changes newest first, a page at a time, back to the first, where next is null", () =>
    run(Effect.gen(function* () {
      const tasks = yield* TaskService.TaskService
      const { project } = yield* setupProject
      const created = []
      for (const title of ["one", "two", "three"]) created.push((yield* tasks.create({ commandId: cmd(), projectId: project.id, title })).seq!)

      const first = yield* list({ project: { key: "CEL" }, limit: 2 })
      expect(seqs(first.events)).toEqual([created[2], created[1]])
      expect(first.next).toBe(created[1])
      const last = yield* list({ project: { key: "CEL" }, limit: 2, before: first.next! })
      expect(seqs(last.events)).toEqual([created[0]])
      expect(last.next).toBeNull()
      // The filter's list comes with the first page only.
      expect(first.actorIds).toHaveLength(1)
      expect(last.actorIds).toBeUndefined()
    })))

  it.effect("a limit outside 1 to 200, or a before that isn't a seq, is Invalid; an unknown project is NotFound", () =>
    run(Effect.gen(function* () {
      yield* setupProject
      expect(yield* Effect.flip(list({ project: { key: "CEL" }, limit: 201 }))).toMatchObject({ _tag: "Invalid", field: "limit" })
      expect(yield* Effect.flip(list({ project: { key: "CEL" }, limit: 0 }))).toMatchObject({ _tag: "Invalid", field: "limit" })
      expect(yield* Effect.flip(list({ project: { key: "CEL" }, before: 1.5 }))).toMatchObject({ _tag: "Invalid", field: "before" })
      expect(yield* Effect.flip(list({ project: { key: "NOPE" } }))).toMatchObject({ _tag: "NotFound" })
    })))

  it.effect("leaves out reorders, migrations, comment edits, reactions, doc republishes and rows of types Cello no longer writes", () =>
    run(Effect.gen(function* () {
      const tasks = yield* TaskService.TaskService
      const comments = yield* CommentService.CommentService
      const documents = yield* DocumentService.DocumentService
      const store = yield* EventStore.EventStore
      const { project, status, workspace } = yield* setupProject
      const { result: a } = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "a", statusId: status["Todo"]!.id })
      const { result: b } = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "b", statusId: status["Todo"]!.id })
      // A reorder within Todo is an event, but not activity.
      expect((yield* tasks.move({ commandId: cmd(), id: a.id, statusId: status["Todo"]!.id, before: b.id })).seq).not.toBeNull()
      const { result: comment } = yield* comments.add({ commandId: cmd(), taskId: a.id, body: "hi" })
      yield* comments.edit({ commandId: cmd(), id: comment.id, body: "hello" })
      yield* comments.react({ commandId: cmd(), commentId: comment.id, emoji: "👍", on: true })
      yield* documents.publish({ commandId: cmd(), project: { key: "CEL" }, slug: "plan", body: "# Plan\n\nv1" })
      yield* documents.publish({ commandId: cmd(), project: { key: "CEL" }, slug: "plan", body: "# Plan\n\nv2" })
      yield* store.append(
        { type: "task.milestone_changed", id: a.id, version: 9, before: null, after: null },
        { ts: 1, commandId: `${MIGRATION_COMMAND_PREFIX}0024_milestones`, actorId: "human", source: null, workspaceId: workspace.id, projectId: project.id },
      )
      yield* rawRow({ type: "task.claimed", projectId: project.id, workspaceId: workspace.id, actorId: "human", entityId: a.id, payload: JSON.stringify({ id: a.id, version: 3 }) })

      expect(types((yield* list({ project: { key: "CEL" } })).events)).toEqual(["document.published", "comment.added", "task.created", "task.created"])
    })))

  it.effect("shows the workspace's column events only between the page's oldest event and before, and none from before the project", () =>
    run(Effect.gen(function* () {
      const tasks = yield* TaskService.TaskService
      const statuses = yield* StatusService.StatusService
      const { workspace } = yield* setupProject
      const before = yield* statuses.create({ commandId: cmd(), workspaceId: workspace.id, name: "Old", color: "#111111" })
      // A second project, so the workspace has a project before the one the feed is about.
      const { result: project } = yield* (yield* ProjectService.ProjectService).create({ commandId: cmd(), workspaceId: workspace.id, name: "Thai", key: "THAI" })
      const t1 = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "1" })
      const column = yield* statuses.create({ commandId: cmd(), workspaceId: workspace.id, name: "Review", color: "#222222" })
      const t2 = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "2" })
      const deleted = yield* statuses.delete({ commandId: cmd(), id: column.result.id })
      const t3 = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "3" })
      const after = yield* statuses.create({ commandId: cmd(), workspaceId: workspace.id, name: "New", color: "#333333" })

      const p1 = yield* list({ project: { key: "THAI" }, limit: 1 })
      expect(seqs(p1.events)).toEqual([after.seq, t3.seq])
      const p2 = yield* list({ project: { key: "THAI" }, limit: 1, before: p1.next! })
      expect(seqs(p2.events)).toEqual([deleted.seq, t2.seq])
      const p3 = yield* list({ project: { key: "THAI" }, limit: 1, before: p2.next! })
      expect(seqs(p3.events)).toEqual([column.seq, t1.seq])
      expect(p3.next).toBeNull()
      expect(seqs([...p1.events, ...p2.events, ...p3.events])).not.toContain(before.seq)
    })))

  it.effect("filters by actor id, rows from before sources were stored included", () =>
    run(Effect.gen(function* () {
      const tasks = yield* TaskService.TaskService
      const { project, workspace } = yield* setupProject
      const { result: task, seq: mine } = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "mine" })
      const theirs = yield* asAgent("Codex")(tasks.create({ commandId: cmd(), projectId: project.id, title: "theirs" }))
      const codex = theirs.result.createdByActorId
      // Before 0032 an agent's change had no source; its actor still says who.
      const old = yield* rawRow({
        type: "task.archived", projectId: project.id, workspaceId: workspace.id, actorId: codex, entityId: task.id,
        payload: JSON.stringify({ id: task.id, version: 2 }),
      })

      const page = yield* list({ project: { key: "CEL" }, actorIds: [codex] })
      expect(seqs(page.events)).toEqual([old, theirs.seq])
      expect([...page.actorIds!].sort()).toEqual([codex, task.createdByActorId].sort())
      expect(seqs((yield* list({ project: { key: "CEL" }, actorIds: [task.createdByActorId] })).events)).toEqual([mine])
    })))

  it.effect("lists who made the column changes the feed shows, and no one whose column change came before the project", () =>
    run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const statuses = yield* StatusService.StatusService
      const { workspace } = yield* setupProject
      const actorOf = (seq: number) => sql<{ actor_id: string }>`SELECT actor_id FROM events WHERE seq = ${seq}`.pipe(Effect.map((r) => r[0]!.actor_id), Effect.orDie)
      const early = yield* asAgent("Gemini")(statuses.create({ commandId: cmd(), workspaceId: workspace.id, name: "Old", color: "#111111" }))
      const { result: project } = yield* (yield* ProjectService.ProjectService).create({ commandId: cmd(), workspaceId: workspace.id, name: "Thai", key: "THAI" })
      const { result: task } = yield* (yield* TaskService.TaskService).create({ commandId: cmd(), projectId: project.id, title: "1" })
      const column = yield* asAgent("Codex")(statuses.create({ commandId: cmd(), workspaceId: workspace.id, name: "Review", color: "#222222" }))

      const page = yield* list({ project: { key: "THAI" } })
      expect(types(page.events)).toEqual(["status.created", "task.created"])
      expect([...page.actorIds!].sort()).toEqual([task.createdByActorId, yield* actorOf(column.seq!)].sort())
      expect(page.actorIds).not.toContain(yield* actorOf(early.seq!))
    })))

  it.effect("skips a row it can't read instead of failing the page", () =>
    run(Effect.gen(function* () {
      const tasks = yield* TaskService.TaskService
      const { project, workspace } = yield* setupProject
      const ok = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "ok" })
      yield* rawRow({ type: "task.archived", projectId: project.id, workspaceId: workspace.id, actorId: "human", payload: "{\"id\": 42}" })

      expect(seqs((yield* list({ project: { key: "CEL" } })).events)).toEqual([ok.seq])
    })))

  it.effect("returns exactly the project's events isActivity keeps, over events of every type", () =>
    run(Effect.gen(function* () {
      const tasks = yield* TaskService.TaskService
      const comments = yield* CommentService.CommentService
      const documents = yield* DocumentService.DocumentService
      const milestones = yield* MilestoneService.MilestoneService
      const labels = yield* LabelService.LabelService
      const statuses = yield* StatusService.StatusService
      const projects = yield* ProjectService.ProjectService
      const store = yield* EventStore.EventStore
      const { project, status, workspace } = yield* setupProject

      yield* projects.update({ commandId: cmd(), id: project.id, description: "x" })
      const { result: label } = yield* labels.create({ commandId: cmd(), projectId: project.id, name: "Bug", color: "#ff0000" })
      yield* labels.update({ commandId: cmd(), id: label.id, color: "#00ff00" })
      const { result: milestone } = yield* milestones.create({ commandId: cmd(), projectId: project.id, name: "M1" })
      yield* milestones.update({ commandId: cmd(), id: milestone.id, goal: "ship" })
      const { result: a } = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "a", statusId: status["Todo"]!.id })
      const { result: b } = yield* asAgent("Codex")(tasks.create({ commandId: cmd(), projectId: project.id, title: "b", statusId: status["Todo"]!.id }))
      yield* tasks.update({ commandId: cmd(), id: a.id, expectedVersion: a.version, title: "a2" })
      yield* tasks.move({ commandId: cmd(), id: a.id, statusId: status["In Progress"]!.id })
      const { result: c } = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "c", statusId: status["Todo"]!.id })
      expect((yield* tasks.move({ commandId: cmd(), id: b.id, statusId: status["Todo"]!.id, before: c.id })).seq).not.toBeNull()
      yield* tasks.setLabels({ commandId: cmd(), id: a.id, add: [label.id], remove: [] })
      yield* tasks.setMilestone({ commandId: cmd(), id: a.id, milestoneId: milestone.id })
      const { result: comment } = yield* asAgent("Codex")(comments.add({ commandId: cmd(), taskId: a.id, body: "on it" }))
      yield* comments.edit({ commandId: cmd(), id: comment.id, body: "on it!" }).pipe(asAgent("Codex"))
      yield* comments.react({ commandId: cmd(), commentId: comment.id, emoji: "👍", on: true })
      yield* comments.react({ commandId: cmd(), commentId: comment.id, emoji: "👍", on: false })
      const { result: other } = yield* comments.add({ commandId: cmd(), taskId: b.id, body: "x" })
      yield* comments.remove({ commandId: cmd(), id: other.id })
      yield* documents.publish({ commandId: cmd(), project: { key: "CEL" }, slug: "plan", body: "# Plan\n\nv1" })
      yield* documents.publish({ commandId: cmd(), project: { key: "CEL" }, slug: "plan", body: "# Plan\n\nv2" })
      yield* documents.archive({ commandId: cmd(), project: { key: "CEL" }, slug: "plan" })
      const { result: column } = yield* statuses.create({ commandId: cmd(), workspaceId: workspace.id, name: "Review", color: "#222222" })
      yield* statuses.update({ commandId: cmd(), id: column.id, color: "#333333" })
      yield* tasks.move({ commandId: cmd(), id: b.id, statusId: column.id })
      yield* statuses.delete({ commandId: cmd(), id: column.id, moveTo: status["Todo"]!.id })
      yield* milestones.close({ commandId: cmd(), id: milestone.id })
      yield* milestones.reopen({ commandId: cmd(), id: milestone.id })
      yield* tasks.archive({ commandId: cmd(), id: b.id })
      yield* tasks.unarchive({ commandId: cmd(), id: b.id })
      yield* labels.archive({ commandId: cmd(), id: label.id })
      yield* store.append(
        { type: "task.milestone_changed", id: a.id, version: 99, before: milestone.id, after: null },
        { ts: 1, commandId: `${MIGRATION_COMMAND_PREFIX}test`, actorId: "human", source: null, workspaceId: workspace.id, projectId: project.id },
      )
      yield* rawRow({ type: "task.claimed", projectId: project.id, workspaceId: workspace.id, actorId: "human", entityId: a.id, payload: JSON.stringify({ id: a.id, version: 3 }) })

      const all = yield* store.readAfter({ workspaceId: workspace.id, projectId: project.id }, 0)
      const firstOfProject = all.find((e) => e.projectId === project.id)!.seq
      const expected = all.filter((e) => e.seq > firstOfProject && isActivity(e)).reverse()
      // Every kind on both sides of the rule is in the seeded events.
      expect(new Set(types(all))).toEqual(new Set([
        "project.created", "project.updated", "label.created", "label.updated", "label.archived", "milestone.created", "milestone.updated",
        "milestone.closed", "milestone.reopened", "task.created", "task.updated", "task.moved", "task.labels_changed",
        "task.milestone_changed", "task.archived", "task.unarchived", "comment.added", "comment.edited", "comment.deleted",
        "reaction.added", "reaction.removed", "document.published", "document.updated", "document.archived",
        "status.created", "status.updated", "status.deleted", "task.claimed",
      ]))
      expect(expected.length).toBeGreaterThan(15)
      const page = yield* list({ project: { key: "CEL" }, limit: 200 })
      expect(page.events.map((e) => [e.seq, e.type])).toEqual(expected.map((e: CelloEvent) => [e.seq, e.type]))
    })))
})
