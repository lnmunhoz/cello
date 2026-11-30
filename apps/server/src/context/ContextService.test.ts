// The CLI's read models: context, task list and task detail.
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as CommentService from "../comment/CommentService.ts"
import * as LabelService from "../label/LabelService.ts"
import * as ProjectService from "../project/ProjectService.ts"
import * as SnapshotService from "../snapshot/SnapshotService.ts"
import * as StatusService from "../status/StatusService.ts"
import * as TaskService from "../task/TaskService.ts"
import { cmd } from "../testing/fixtures.ts"
import { asAgent, asHuman, services } from "../testing/TestLayers.ts"
import { ContextService } from "./ContextService.ts"

const run = <A, E>(effect: Effect.Effect<A, E, any>) => asHuman(effect).pipe(Effect.provide(services())) as Effect.Effect<A, E>

const REPO = "/Users/lnmunhoz/projects/cello"
const agent = asAgent("Claude Code")

/** Project CEL linked to REPO, a "cli" label, and tasks CEL-1 (Todo), CEL-2 (Done), CEL-3 (Todo, labelled). */
const setup = Effect.gen(function* () {
  const snapshot = yield* (yield* SnapshotService.SnapshotService).get()
  const workspaceId = snapshot.workspaces[0]!.id
  const status = Object.fromEntries(snapshot.statuses.map((s) => [s.name, s]))
  const { result: project } = yield* (yield* ProjectService.ProjectService).create({
    commandId: cmd(), workspaceId, name: "Cello", key: "CEL", repoPath: REPO,
  })
  const { result: label } = yield* (yield* LabelService.LabelService).create({ commandId: cmd(), projectId: project.id, name: "cli", color: "#26B5CE" })
  const tasks = yield* TaskService.TaskService
  const make = (title: string, statusId: string, labelIds: string[] = []) =>
    tasks.create({ commandId: cmd(), projectId: project.id, title, statusId, labelIds }).pipe(Effect.map((w) => w.result))
  const one = yield* make("One", status["Todo"]!.id)
  const two = yield* make("Two", status["Done"]!.id)
  const three = yield* make("Three", status["Todo"]!.id, [label.id])
  return { project, status, label, tasks, one, two, three, context: yield* ContextService }
})

describe("ContextService.context", () => {
  it.effect("shows the project, its statuses and labels, who is calling and recent activity with each change's source", () =>
    run(Effect.gen(function* () {
      const { context, project, label, tasks, one, three } = yield* setup
      yield* agent((yield* CommentService.CommentService).add({ commandId: cmd(), taskId: one.id, body: "Started" }))
      yield* tasks.update({ commandId: cmd(), id: three.id, expectedVersion: three.version, title: "Three, renamed" })

      // Another project's labels aren't CEL's (CEL-80).
      const { result: thai } = yield* (yield* ProjectService.ProjectService).create({ commandId: cmd(), workspaceId: project.workspaceId, name: "Thai", key: "THAI" })
      yield* (yield* LabelService.LabelService).create({ commandId: cmd(), projectId: thai.id, name: "decks", color: "#8D7B68" })

      const ctx = yield* agent(context.context({ repoPath: REPO }))
      expect(ctx.project.id).toBe(project.id)
      expect(ctx.statuses.map((s) => s.name)).toEqual(["Backlog", "Todo", "In Progress", "Done", "Canceled"])
      expect(ctx.labels.map((l) => l.id)).toEqual([label.id])
      expect(ctx.actor).toMatchObject({ kind: "agent", name: "Claude Code" })
      expect(ctx.recent.slice(0, 2).map((a) => [a.event.type, a.taskKey, (a.event as { source?: string | null }).source ?? null])).toEqual([
        ["task.updated", three.key, null],
        ["comment.added", one.key, "Claude Code"],
      ])
      // Project-level events (project and label creation) aren't activity on tasks.
      expect(ctx.recent.every((a) => a.taskKey !== null)).toBe(true)
      expect((yield* context.context({ key: "CEL" })).actor).toMatchObject({ kind: "human" })
    })))

  it.effect("fails with NotFound for a folder no project is linked to", () =>
    run(Effect.gen(function* () {
      const { context } = yield* setup
      expect(yield* Effect.flip(context.context({ repoPath: "/elsewhere" }))).toMatchObject({ _tag: "NotFound", entity: "project" })
    })))
})

describe("ContextService.taskList", () => {
  it.effect("lists open tasks by default; filters by status or label name", () =>
    run(Effect.gen(function* () {
      const { context, tasks, one, two, three } = yield* setup
      const keys = (list: { tasks: ReadonlyArray<{ key: string }> }) => list.tasks.map((t) => t.key)
      expect(keys(yield* context.taskList({ project: { key: "CEL" } }))).toEqual([one.key, three.key])
      expect(keys(yield* context.taskList({ project: { key: "CEL" }, status: "done" }))).toEqual([two.key])
      expect(keys(yield* context.taskList({ project: { key: "CEL" }, label: "CLI" }))).toEqual([three.key])
      expect(keys(yield* agent(context.taskList({ project: { repoPath: REPO } })))).toEqual([one.key, three.key])
      yield* tasks.archive({ commandId: cmd(), id: one.id })
      expect(keys(yield* context.taskList({ project: { key: "CEL" } }))).toEqual([three.key])
    })))

  it.effect("an unknown status or label is Invalid and lists the real ones", () =>
    run(Effect.gen(function* () {
      const { context } = yield* setup
      expect(yield* Effect.flip(context.taskList({ project: { key: "CEL" }, status: "Doing" }))).toMatchObject({
        _tag: "Invalid",
        field: "status",
        reason: "no status named \"Doing\". Statuses: Backlog, Todo, In Progress, Done, Canceled",
      })
      expect(yield* Effect.flip(context.taskList({ project: { key: "CEL" }, label: "nope" }))).toMatchObject({
        _tag: "Invalid",
        field: "label",
        reason: "no label named \"nope\". Labels: cli",
      })
    })))
})

describe("ContextService.taskList: custom columns (CEL-234)", () => {
  it.effect("the default list shows a custom Active column; --status picks the live column over a deleted one of the same name", () =>
    run(Effect.gen(function* () {
      const { context, project, status, one, three } = yield* setup
      const statuses = yield* StatusService.StatusService
      const tasks = yield* TaskService.TaskService
      const keys = (list: { tasks: ReadonlyArray<{ key: string }> }) => list.tasks.map((t) => t.key)
      const workspaceId = project.workspaceId
      const { result: oldReview } = yield* statuses.create({ commandId: cmd(), workspaceId, name: "Review", color: "#A855F7" })
      yield* statuses.delete({ commandId: cmd(), id: oldReview.id })
      const { result: review } = yield* statuses.create({ commandId: cmd(), workspaceId, name: "Review", color: "#A855F7", before: status["Done"]!.id })
      const { result: four } = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "Four", statusId: review.id })
      expect(keys(yield* context.taskList({ project: { key: "CEL" } }))).toEqual([one.key, three.key, four.key])
      expect(keys(yield* context.taskList({ project: { key: "CEL" }, status: "review" }))).toEqual([four.key])
    })))

  it.effect("a deleted column's name is unknown, and the error lists only live columns", () =>
    run(Effect.gen(function* () {
      const { context, status } = yield* setup
      yield* (yield* StatusService.StatusService).delete({ commandId: cmd(), id: status["Canceled"]!.id })
      expect(yield* Effect.flip(context.taskList({ project: { key: "CEL" }, status: "Canceled" }))).toMatchObject({
        field: "status",
        reason: "no status named \"Canceled\". Statuses: Backlog, Todo, In Progress, Done",
      })
    })))
})

describe("ContextService.taskDetail", () => {
  it.effect("returns the task with its comments, history and the names to print them", () =>
    run(Effect.gen(function* () {
      const { context, one, project } = yield* setup
      yield* agent((yield* CommentService.CommentService).add({ commandId: cmd(), taskId: one.id, body: "On it" }))
      const detail = yield* context.taskDetail("cel-1")
      expect(detail.task.key).toBe(one.key)
      expect(detail.project.id).toBe(project.id)
      expect(detail.comments.map((c) => c.body)).toEqual(["On it"])
      expect(detail.history.map((e) => e.type)).toEqual(["task.created"])
      expect(detail.actors.map((a) => a.name)).toEqual(expect.arrayContaining(["Lucas", "Claude Code"]))
      expect(yield* Effect.flip(context.taskDetail("CEL-99"))).toMatchObject({ _tag: "NotFound", entity: "task", id: "CEL-99" })
    })))
})

// CEL-160: what the comment thread weaves between comments: the builds that name the task.
describe("ContextService.taskTimeline", () => {
  it.effect("lists the builds that name the task", () =>
    run(Effect.gen(function* () {
      const { context, one, two } = yield* setup
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO builds (id, number, version, commit_hash, web_built_at, started_at, last_started_at, changes, created_at) VALUES
        ('b1', 1, '0.4.9', 'aaaaaaa', 1, 100, 100, ${JSON.stringify([`merge: the timeline (${one.key})`, `docs: x (${two.key})`])}, 100),
        ('b2', 2, '0.4.10', 'bbbbbbb', 2, 200, 200, ${JSON.stringify([`merge: another (${two.key})`])}, 200)`

      expect((yield* context.taskTimeline(one.id)).releases.map((b) => [b.number, b.version])).toEqual([[1, "0.4.9"]])
      expect((yield* context.taskTimeline(two.id)).releases.map((b) => b.number)).toEqual([1, 2])
      expect(yield* Effect.flip(context.taskTimeline("no-such-task"))).toMatchObject({ _tag: "NotFound", entity: "task" })
    })))
})

describe("ContextService.labelList", () => {
  it.effect("lists the project's labels, archived ones too, with how many of its live tasks carry each; not another project's", () =>
    run(Effect.gen(function* () {
      const { context, project, status, label, tasks, one, two } = yield* setup
      const labels = yield* LabelService.LabelService
      const { result: ui } = yield* labels.create({ commandId: cmd(), projectId: project.id, name: "ui", color: "#3B82F6" })
      const { result: old } = yield* labels.create({ commandId: cmd(), projectId: project.id, name: "old", color: "#6B7280" })
      yield* tasks.setLabels({ commandId: cmd(), id: one.id, add: [label.id, ui.id], remove: [] })
      yield* tasks.setLabels({ commandId: cmd(), id: two.id, add: [ui.id], remove: [] })
      yield* labels.archive({ commandId: cmd(), id: old.id })
      // An archived task doesn't count. Another project has its own "ui", carried by its own task.
      yield* tasks.archive({ commandId: cmd(), id: two.id })
      const { result: thai } = yield* (yield* ProjectService.ProjectService).create({
        commandId: cmd(), workspaceId: project.workspaceId, name: "Thai", key: "THAI",
      })
      const { result: thaiUi } = yield* labels.create({ commandId: cmd(), projectId: thai.id, name: "ui", color: "#3B82F6" })
      yield* tasks.create({ commandId: cmd(), projectId: thai.id, title: "Elsewhere", statusId: status["Todo"]!.id, labelIds: [thaiUi.id] })

      const list = yield* context.labelList({ repoPath: REPO })
      expect(list.project.key).toBe("CEL")
      expect(list.labels.map((l) => [l.label.name, l.tasks, l.label.archivedAt === null])).toEqual([
        ["cli", 2, true],
        ["old", 0, false],
        ["ui", 1, true],
      ])
      expect(list.labels.find((l) => l.label.name === "ui")!.label.id).toBe(ui.id)
      const thaiList = yield* context.labelList({ key: "THAI" })
      expect(thaiList.labels.map((l) => [l.label.name, l.tasks])).toEqual([["ui", 1]])
      expect(yield* Effect.flip(context.labelList({ key: "NOPE" }))).toMatchObject({ _tag: "NotFound", entity: "project" })
    })))
})
