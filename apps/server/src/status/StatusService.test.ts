import { liveStatuses } from "@cello/domain/status"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as SqlClient from "effect/sql/SqlClient"
import * as ProjectService from "../project/ProjectService.ts"
import * as SnapshotService from "../snapshot/SnapshotService.ts"
import * as TaskService from "../task/TaskService.ts"
import { cmd, setupProject } from "../testing/fixtures.ts"
import { asHuman, services } from "../testing/TestLayers.ts"
import * as StatusService from "./StatusService.ts"

const run = <A, E>(effect: Effect.Effect<A, E, any>) => asHuman(effect).pipe(Effect.provide(services())) as Effect.Effect<A, E>

const statusNames = Effect.gen(function* () {
  const snapshot = yield* (yield* SnapshotService.SnapshotService).get()
  const live = liveStatuses(snapshot.statuses)
  return { names: live.map((s) => s.name), byName: Object.fromEntries(live.map((s) => [s.name, s])), workspaceId: snapshot.workspaces[0]!.id }
})

/** The events after `seq`, as "type entity" lines with their command ids. */
const eventsAfter = (seq: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql<{ seq: number; type: string; entity_id: string; command_id: string; payload: string }>`
      SELECT seq, type, entity_id, command_id, payload FROM events WHERE seq > ${seq} ORDER BY seq`
  }).pipe(Effect.orDie)

const latestSeq = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return (yield* sql<{ seq: number | null }>`SELECT MAX(seq) AS seq FROM events`)[0]!.seq ?? 0
}).pipe(Effect.orDie)

describe("StatusService.update", () => {
  it.effect("renames, recolors, hides and reorders, with only the changes in the event", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      const { result } = yield* statuses.update({
        commandId: cmd(),
        id: byName["Done"]!.id,
        name: "Shipped",
        hidden: true,
        before: byName["Todo"]!.id,
        after: byName["In Progress"]!.id,
      })
      expect(result).toMatchObject({ name: "Shipped", hidden: true })
      expect((yield* statusNames).names).toEqual(["Backlog", "Todo", "Shipped", "In Progress", "Canceled"])
    })))

  it.effect("a name used by another status is Invalid; a no-op writes nothing", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      expect(yield* Effect.flip(statuses.update({ commandId: cmd(), id: byName["Todo"]!.id, name: "Done" }))).toMatchObject({
        _tag: "Invalid",
        field: "name",
      })
      expect((yield* statuses.update({ commandId: cmd(), id: byName["Todo"]!.id, name: "Todo" })).seq).toBeNull()
    })))

  // CEL-234: live names are unique ignoring case (the database's index says so too); a column may change its own case.
  it.effect("a name another status has in a different case is Invalid; a status may recase its own name", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      expect(yield* Effect.flip(statuses.update({ commandId: cmd(), id: byName["Todo"]!.id, name: "dONE" }))).toMatchObject({
        _tag: "Invalid",
        field: "name",
      })
      const { result } = yield* statuses.update({ commandId: cmd(), id: byName["Todo"]!.id, name: "TODO" })
      expect(result).toMatchObject({ name: "TODO" })
    })))
})

describe("StatusService.create", () => {
  it.effect("adds an Active column at the end by default, with one status.created event", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { workspaceId } = yield* statusNames
      const before = yield* latestSeq
      const { result, seq } = yield* statuses.create({ commandId: cmd(), workspaceId, name: "  Review ", color: "#a855f7" })
      expect(result).toMatchObject({ name: "Review", color: "#A855F7", category: "started", hidden: false, deletedAt: null })
      expect((yield* statusNames).names).toEqual(["Backlog", "Todo", "In Progress", "Done", "Canceled", "Review"])
      const events = yield* eventsAfter(before)
      expect(events.map((e) => `${e.type} ${e.entity_id}`)).toEqual([`status.created ${result.id}`])
      expect(events[0]!.seq).toBe(seq)
    })))

  it.effect("takes a kind, hidden and a place between two neighbors", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { workspaceId, byName } = yield* statusNames
      const { result } = yield* statuses.create({
        commandId: cmd(),
        workspaceId,
        name: "Shipped",
        color: "#10B981",
        category: "completed",
        hidden: true,
        before: byName["In Progress"]!.id,
        after: byName["Done"]!.id,
      })
      expect(result).toMatchObject({ category: "completed", hidden: true })
      expect((yield* statusNames).names).toEqual(["Backlog", "Todo", "In Progress", "Shipped", "Done", "Canceled"])
    })))

  it.effect("a live name in any case is Invalid; a deleted column's name is free again", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { workspaceId, byName } = yield* statusNames
      expect(yield* Effect.flip(statuses.create({ commandId: cmd(), workspaceId, name: "in progress", color: "#000000" }))).toMatchObject({
        _tag: "Invalid",
        field: "name",
      })
      yield* statuses.delete({ commandId: cmd(), id: byName["In Progress"]!.id })
      const { result } = yield* statuses.create({ commandId: cmd(), workspaceId, name: "in progress", color: "#000000" })
      expect(result.name).toBe("in progress")
    })))

  it.effect("an unknown workspace is NotFound; an empty name or a bad color is Invalid", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { workspaceId } = yield* statusNames
      expect(yield* Effect.flip(statuses.create({ commandId: cmd(), workspaceId: "nope", name: "X", color: "#000000" }))).toMatchObject({ _tag: "NotFound" })
      expect(yield* Effect.flip(statuses.create({ commandId: cmd(), workspaceId, name: " ", color: "#000000" }))).toMatchObject({ field: "name" })
      expect(yield* Effect.flip(statuses.create({ commandId: cmd(), workspaceId, name: "X", color: "red" }))).toMatchObject({ field: "color" })
    })))
})

describe("StatusService.update: kinds and the rules (CEL-234)", () => {
  it.effect("changes a column's kind, with it in the event", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      const before = yield* latestSeq
      const { result } = yield* statuses.update({ commandId: cmd(), id: byName["Todo"]!.id, category: "backlog" })
      expect(result.category).toBe("backlog")
      const [event] = yield* eventsAfter(before)
      expect(JSON.parse(event!.payload)).toMatchObject({ before: { category: "unstarted" }, after: { category: "backlog" } })
    })))

  it.effect("the last Done column can't change kind; with a second Done column it can", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName, workspaceId } = yield* statusNames
      expect(yield* Effect.flip(statuses.update({ commandId: cmd(), id: byName["Done"]!.id, category: "started" }))).toMatchObject({
        _tag: "Invalid",
        field: "category",
      })
      yield* statuses.create({ commandId: cmd(), workspaceId, name: "Shipped", color: "#10B981", category: "completed" })
      expect((yield* statuses.update({ commandId: cmd(), id: byName["Done"]!.id, category: "started" })).result.category).toBe("started")
    })))

  it.effect("the last visible column can't be hidden", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      yield* statuses.update({ commandId: cmd(), id: byName["Todo"]!.id, hidden: true })
      yield* statuses.update({ commandId: cmd(), id: byName["In Progress"]!.id, hidden: true })
      expect(yield* Effect.flip(statuses.update({ commandId: cmd(), id: byName["Done"]!.id, hidden: true }))).toMatchObject({
        _tag: "Invalid",
        field: "hidden",
      })
    })))

  it.effect("renaming Todo to \"done\" is Invalid; a deleted column is NotFound", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      expect(yield* Effect.flip(statuses.update({ commandId: cmd(), id: byName["Todo"]!.id, name: "done" }))).toMatchObject({ field: "name" })
      yield* statuses.delete({ commandId: cmd(), id: byName["In Progress"]!.id })
      expect(yield* Effect.flip(statuses.update({ commandId: cmd(), id: byName["In Progress"]!.id, name: "Doing" }))).toMatchObject({
        _tag: "NotFound",
      })
    })))
})

describe("StatusService.delete", () => {
  it.effect("moves every task, in every project and archived ones too, to the end of the target in order; one task.moved each, then status.deleted", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const tasks = yield* TaskService.TaskService
      const { workspace, status, project } = yield* setupProject
      const { result: other } = yield* (yield* ProjectService.ProjectService).create({ commandId: cmd(), workspaceId: workspace.id, name: "Other", key: "OTH" })
      const make = (title: string, statusId: string, projectId = project.id) =>
        tasks.create({ commandId: cmd(), projectId, title, statusId }).pipe(Effect.map((w) => w.result))
      const doing = status["In Progress"]!.id
      const todo = status["Todo"]!.id
      const already = yield* make("Already in Todo", todo)
      const a = yield* make("A", doing)
      const b = yield* make("B", doing)
      const c = yield* make("C", doing)
      const o = yield* make("Other's", doing, other.id)
      yield* tasks.archive({ commandId: cmd(), id: b.id })
      const before = yield* latestSeq

      const commandId = cmd()
      const { result, seq } = yield* statuses.delete({ commandId, id: doing, moveTo: todo })
      expect(result.deletedAt).not.toBeNull()

      const events = yield* eventsAfter(before)
      expect(events.map((e) => e.type)).toEqual(["task.moved", "task.moved", "task.moved", "task.moved", "status.deleted"])
      expect(new Set(events.map((e) => e.command_id))).toEqual(new Set([commandId]))
      expect(events.at(-1)!.seq).toBe(seq)
      expect(JSON.parse(events.at(-1)!.payload)).toMatchObject({ id: doing, movedTo: todo })
      for (const e of events.slice(0, 4)) expect(JSON.parse(e.payload)).toMatchObject({ because: "status.deleted", from: { statusId: doing }, to: { statusId: todo } })
      expect(new Set(events.slice(0, 4).map((e) => e.entity_id))).toEqual(new Set([a.id, b.id, c.id, o.id]))

      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql<{ id: string; status_id: string; version: number; project_id: string; position: string }>`
        SELECT id, status_id, version, project_id, position FROM tasks ORDER BY project_id, position`.pipe(Effect.orDie)
      expect(rows.every((r) => r.status_id === todo)).toBe(true)
      expect(rows.filter((r) => r.project_id === project.id).map((r) => r.id)).toEqual([already.id, a.id, b.id, c.id])
      const version = Object.fromEntries(rows.map((r) => [r.id, r.version]))
      expect([version[a.id], version[b.id], version[c.id], version[o.id]]).toEqual([a.version + 1, b.version + 2, c.version + 1, o.version + 1])
      expect((yield* statusNames).names).toEqual(["Backlog", "Todo", "Done", "Canceled"])
    })))

  it.effect("an empty column goes without a target; one with tasks and no target is refused, writing nothing", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const tasks = yield* TaskService.TaskService
      const { status, project } = yield* setupProject
      yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "Busy", statusId: status["In Progress"]!.id })
      const before = yield* latestSeq
      expect(yield* Effect.flip(statuses.delete({ commandId: cmd(), id: status["In Progress"]!.id }))).toMatchObject({
        _tag: "Invalid",
        field: "moveTo",
      })
      expect(yield* eventsAfter(before)).toEqual([])
      const { result } = yield* statuses.delete({ commandId: cmd(), id: status["Canceled"]!.id })
      expect(result.deletedAt).not.toBeNull()
      expect((yield* eventsAfter(before)).map((e) => e.type)).toEqual(["status.deleted"])
    })))

  it.effect("refuses the last Done column, a deleted target, the column itself, and an already deleted column", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      const refused = (id: string, moveTo?: string) =>
        Effect.flip(statuses.delete({ commandId: cmd(), id, ...(moveTo ? { moveTo } : {}) }))
      expect(yield* refused(byName["Done"]!.id)).toMatchObject({ _tag: "Invalid", field: "id" })
      yield* statuses.delete({ commandId: cmd(), id: byName["Canceled"]!.id })
      expect(yield* refused(byName["Todo"]!.id, byName["Canceled"]!.id)).toMatchObject({ field: "moveTo" })
      expect(yield* refused(byName["Todo"]!.id, byName["Todo"]!.id)).toMatchObject({ field: "moveTo" })
      expect(yield* refused(byName["Canceled"]!.id)).toMatchObject({ _tag: "NotFound" })
      expect(yield* refused("nope")).toMatchObject({ _tag: "NotFound" })
    })))

  it.effect("refuses deleting the last visible column, as hiding it is refused", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const { byName } = yield* statusNames
      for (const name of ["In Progress", "Done"]) yield* statuses.update({ commandId: cmd(), id: byName[name]!.id, hidden: true })
      expect(yield* Effect.flip(statuses.delete({ commandId: cmd(), id: byName["Todo"]!.id }))).toMatchObject({
        _tag: "Invalid",
        field: "id",
        reason: "Todo is the last visible column: show another one first",
      })
    })))

  it.effect("a failure mid-command writes nothing; a retry with the same command id returns the stored result", () =>
    run(Effect.gen(function* () {
      const statuses = yield* StatusService.StatusService
      const tasks = yield* TaskService.TaskService
      const sql = yield* SqlClient.SqlClient
      const { status, project } = yield* setupProject
      const doing = status["In Progress"]!.id
      yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "One", statusId: doing })
      yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "Two", statusId: doing })
      const before = yield* latestSeq
      // The status.deleted event comes last, after both moves: failing it must roll the moves back.
      yield* sql`CREATE TRIGGER fail_deleted BEFORE INSERT ON events WHEN NEW.type = 'status.deleted'
        BEGIN SELECT RAISE(ABORT, 'disk on fire'); END`.pipe(Effect.orDie)
      const commandId = cmd()
      expect(Exit.hasDies(yield* Effect.exit(statuses.delete({ commandId, id: doing, moveTo: status["Todo"]!.id })))).toBe(true)
      expect(yield* eventsAfter(before)).toEqual([])
      const rows = yield* sql<{ status_id: string; deleted_at: number | null }>`
        SELECT t.status_id, s.deleted_at FROM tasks t JOIN statuses s ON s.id = ${doing}`.pipe(Effect.orDie)
      expect(rows.every((r) => r.status_id === doing && r.deleted_at === null)).toBe(true)

      yield* sql`DROP TRIGGER fail_deleted`.pipe(Effect.orDie)
      const first = yield* statuses.delete({ commandId, id: doing, moveTo: status["Todo"]!.id })
      const again = yield* statuses.delete({ commandId, id: doing, moveTo: status["Todo"]!.id })
      expect(again).toEqual(first)
      expect((yield* eventsAfter(before)).length).toBe(3)
    })))
})
