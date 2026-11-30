// What the CLI prints: a project's context, task lists and one task in full. Each
// method returns everything one command needs, so a CLI command is one RPC call.
import type { Actor, Milestone, Project, ProjectRef } from "@cello/contract/entities"
import { Invalid, NotFound } from "@cello/contract/errors"
import type { CelloEvent } from "@cello/contract/events"
import { Caller } from "@cello/contract/rpcs"
import type { Activity, LabelList, MilestoneDetail, MilestoneList, MilestoneSummary, ProjectContext, TaskDetail, TaskList, TaskTimeline } from "@cello/contract/views"
import { findMilestone, milestoneProgress } from "@cello/domain/milestone"
import { isActiveCategory } from "@cello/domain/status"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import { buildsNaming } from "../build/BuildHistory.ts"
import * as CommentService from "../comment/CommentService.ts"
import * as DocumentService from "../document/DocumentService.ts"
import * as EventStore from "../events/EventStore.ts"
import { selectActors, selectLabels, selectMilestones, selectProjects, selectStatuses, selectTasks } from "../persistence/rows.ts"
import * as ProfileService from "../profile/ProfileService.ts"
import * as ProjectService from "../project/ProjectService.ts"
import * as TaskService from "../task/TaskService.ts"

export interface TaskListQuery {
  readonly project: ProjectRef
  readonly status?: string
  readonly label?: string
  /** A milestone by name, or "none" (CEL-113). */
  readonly milestone?: string
}

export class ContextService extends Context.Service<ContextService, {
  readonly context: (ref: ProjectRef) => Effect.Effect<ProjectContext, NotFound | Invalid, Caller>
  readonly taskList: (query: TaskListQuery) => Effect.Effect<TaskList, NotFound | Invalid>
  readonly taskDetail: (key: string) => Effect.Effect<TaskDetail, NotFound>
  /** The builds that name the task (CEL-160), oldest first. */
  readonly taskTimeline: (id: string) => Effect.Effect<TaskTimeline, NotFound>
  readonly labelList: (ref: ProjectRef) => Effect.Effect<LabelList, NotFound | Invalid>
  /** The project's milestones in order, closed ones too, each with its progress (CEL-113). */
  readonly milestoneList: (ref: ProjectRef) => Effect.Effect<MilestoneList, NotFound | Invalid>
  /** One milestone by name (any case), with its progress and its tasks that aren't archived. */
  readonly milestoneDetail: (ref: ProjectRef, name: string) => Effect.Effect<MilestoneDetail, NotFound | Invalid>
}>()("cello/ContextService") {}

/** How many recent events `context` shows. */
const RECENT = 15

/** The task an event is about, by id; comment edits and deletes only know the comment. */
const taskIdOf = (e: CelloEvent): { readonly taskId: string } | { readonly commentId: string } | null => {
  switch (e.type) {
    case "task.created":
      return { taskId: e.task.id }
    case "comment.added":
      return { taskId: e.comment.taskId }
    case "comment.edited":
    case "comment.deleted":
      return { commentId: e.id }
    default:
      return e.type.startsWith("task.") ? { taskId: (e as { id: string }).id } : null
  }
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const projects = yield* ProjectService.ProjectService
  const tasks = yield* TaskService.TaskService
  const comments = yield* CommentService.CommentService
  const store = yield* EventStore.EventStore
  const documents = yield* DocumentService.DocumentService
  const profiles = yield* ProfileService.ProfileService

  /** The names a project's ids point at. */
  const projectNames = (project: Project) =>
    Effect.gen(function* () {
      return {
        project,
        statuses: yield* selectStatuses(sql, sql`s.workspace_id = ${project.workspaceId}`),
        labels: yield* selectLabels(sql, sql`l.project_id = ${project.id} AND l.archived_at IS NULL`),
        milestones: yield* selectMilestones(sql, sql`m.project_id = ${project.id}`),
        actors: yield* selectActors(sql),
      }
    })

  /** Each milestone with its progress, from the project's tasks (CEL-113). */
  const summaries = (project: Project, milestones: ReadonlyArray<Milestone>) =>
    Effect.gen(function* () {
      if (milestones.length === 0) return []
      const statuses = yield* selectStatuses(sql, sql`s.workspace_id = ${project.workspaceId}`)
      const rows = yield* selectTasks(sql, sql`t.project_id = ${project.id} AND t.milestone_id IS NOT NULL`)
      return milestones.map((milestone): MilestoneSummary => ({
        milestone,
        progress: milestoneProgress(rows.filter((t) => t.milestoneId === milestone.id), statuses),
      }))
    })

  /** A milestone of the project by name (@cello/domain/milestone's matcher, as the CLI's); a miss is Invalid with its sentence. */
  const milestoneNamed = (project: Project, milestones: ReadonlyArray<Milestone>, name: string, allowNone: boolean) => {
    const match = findMilestone(milestones, name, { projectKey: project.key, allowNone })
    return "found" in match ? Effect.succeed(match.found) : Effect.fail(new Invalid({ field: "milestone", reason: match.problem }))
  }

  const withKeys = (events: ReadonlyArray<CelloEvent>) =>
    Effect.gen(function* () {
      const refs = events.map(taskIdOf)
      const commentIds = refs.flatMap((r) => (r && "commentId" in r ? [r.commentId] : []))
      const commentTasks = commentIds.length === 0
        ? []
        : yield* sql<{ id: string; task_id: string }>`SELECT id, task_id FROM comments WHERE ${sql.in("id", commentIds)}`
      const taskIds = [
        ...refs.flatMap((r) => (r && "taskId" in r ? [r.taskId] : [])),
        ...commentTasks.map((c) => c.task_id),
      ]
      const keys = new Map(
        taskIds.length === 0 ? [] : (yield* selectTasks(sql, sql`${sql.in("t.id", [...new Set(taskIds)])}`)).map((t) => [t.id, t.key]),
      )
      return events.map((event, i): Activity => {
        const ref = refs[i]
        const taskId = ref === null || ref === undefined
          ? undefined
          : "taskId" in ref
          ? ref.taskId
          : commentTasks.find((c) => c.id === ref.commentId)?.task_id
        return { event, taskKey: (taskId && keys.get(taskId)) ?? null }
      })
    })

  const context = Effect.fn("ContextService.context")(function* (ref: ProjectRef) {
    const caller = yield* Caller
    const project = yield* projects.resolve(ref)
    const names = yield* projectNames(project)
    return {
      ...names,
      actor: names.actors.find((a: Actor) => a.id === caller.actorId)!,
      recent: yield* withKeys(yield* store.recent(project.id, RECENT)),
      profile: yield* profiles.get({ key: project.key }),
      openMilestones: yield* summaries(project, names.milestones.filter((m) => m.state === "open")),
    }
  }, Effect.catchTag("SqlError", Effect.die))

  const taskList = Effect.fn("ContextService.taskList")(function* (query: TaskListQuery) {
    const project = yield* projects.resolve(query.project)
    const statuses = yield* selectStatuses(sql, sql`s.workspace_id = ${project.workspaceId}`)
    const labels = yield* selectLabels(sql, sql`l.project_id = ${project.id} AND l.archived_at IS NULL`)
    const status = query.status === undefined ? undefined : statuses.find((s) => sameName(s.name, query.status!))
    if (query.status !== undefined && !status) {
      return yield* new Invalid({
        field: "status",
        reason: `no status named "${query.status}". Statuses: ${statuses.map((s) => s.name).join(", ")}`,
      })
    }
    const label = query.label === undefined ? undefined : labels.find((l) => sameName(l.name, query.label!))
    if (query.label !== undefined && !label) {
      return yield* new Invalid({
        field: "label",
        reason: `no label named "${query.label}". Labels: ${labels.map((l) => l.name).join(", ") || "none yet"}`,
      })
    }
    const milestone = query.milestone === undefined
      ? undefined
      : yield* milestoneNamed(project, yield* selectMilestones(sql, sql`m.project_id = ${project.id}`), query.milestone, true)
    const open = new Set(statuses.filter((s) => isActiveCategory(s.category)).map((s) => s.id))
    const order = new Map(statuses.map((s, i) => [s.id, i]))
    const rows = (yield* selectTasks(sql, sql`t.project_id = ${project.id} AND t.archived_at IS NULL`)).filter((t) =>
      (status ? t.statusId === status.id : open.has(t.statusId)) && (label === undefined || t.labelIds.includes(label.id)) &&
      (milestone === undefined || t.milestoneId === (milestone?.id ?? null))
    )
    const sorted = [...rows].sort((a, b) => order.get(a.statusId)! - order.get(b.statusId)! || (a.position < b.position ? -1 : 1))
    return { ...(yield* projectNames(project)), tasks: sorted }
  }, Effect.catchTag("SqlError", Effect.die))

  const taskDetail = Effect.fn("ContextService.taskDetail")(function* (key: string) {
    const task = yield* tasks.byKey(key)
    const [project] = yield* selectProjects(sql, sql`p.id = ${task.projectId}`)
    const history = yield* tasks.history(task.id)
    const list = yield* comments.list(task.id)
    return { ...(yield* projectNames(project!)), task, comments: list, documents: yield* documents.ofTask(task.id), history }
  }, Effect.catchTag("SqlError", Effect.die))

  const taskTimeline = Effect.fn("ContextService.taskTimeline")(function* (id: string) {
    const [task] = yield* selectTasks(sql, sql`t.id = ${id}`)
    if (!task) return yield* Effect.fail(new NotFound({ entity: "task", id }))
    return { releases: yield* buildsNaming(sql, task.key) }
  }, Effect.catchTag("SqlError", Effect.die))

  const labelList = Effect.fn("ContextService.labelList")(function* (ref: ProjectRef) {
    const project = yield* projects.resolve(ref)
    const labels = yield* selectLabels(sql, sql`l.project_id = ${project.id}`)
    const counts = yield* sql<{ label_id: string; tasks: number }>`
      SELECT tl.label_id, COUNT(*) AS tasks FROM task_labels tl JOIN tasks t ON t.id = tl.task_id
      WHERE t.project_id = ${project.id} AND t.archived_at IS NULL
      GROUP BY tl.label_id`
    const byLabel = new Map(counts.map((c) => [c.label_id, Number(c.tasks)]))
    return { project, labels: labels.map((label) => ({ label, tasks: byLabel.get(label.id) ?? 0 })) }
  }, Effect.catchTag("SqlError", Effect.die))

  const milestoneList = Effect.fn("ContextService.milestoneList")(function* (ref: ProjectRef) {
    const project = yield* projects.resolve(ref)
    return { project, milestones: yield* summaries(project, yield* selectMilestones(sql, sql`m.project_id = ${project.id}`)) }
  }, Effect.catchTag("SqlError", Effect.die))

  const milestoneDetail = Effect.fn("ContextService.milestoneDetail")(function* (ref: ProjectRef, name: string) {
    const project = yield* projects.resolve(ref)
    const milestones = yield* selectMilestones(sql, sql`m.project_id = ${project.id}`)
    const milestone = (yield* milestoneNamed(project, milestones, name, false))!
    const statuses = yield* selectStatuses(sql, sql`s.workspace_id = ${project.workspaceId}`)
    const order = new Map(statuses.map((s, i) => [s.id, i]))
    const rows = (yield* selectTasks(sql, sql`t.project_id = ${project.id} AND t.milestone_id = ${milestone.id} AND t.archived_at IS NULL`))
      .sort((a, b) => order.get(a.statusId)! - order.get(b.statusId)! || (a.position < b.position ? -1 : 1))
    return {
      ...(yield* projectNames(project)),
      milestone,
      progress: milestoneProgress(rows, statuses),
      tasks: rows,
    }
  }, Effect.catchTag("SqlError", Effect.die))

  return ContextService.of({ context, taskList, taskDetail, taskTimeline, labelList, milestoneList, milestoneDetail })
})

export const layer = Layer.effect(ContextService, make)
