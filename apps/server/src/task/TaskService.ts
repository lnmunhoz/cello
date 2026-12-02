// Tasks: numbered per project, ordered within (project, status), versioned on every change.
import type { CelloEvent } from "@cello/contract/events"
import type { Priority, Task } from "@cello/contract/entities"
import { Invalid, NotFound, VersionConflict } from "@cello/contract/errors"
import type { Caller } from "@cello/contract/rpcs"
import { closedMilestoneReason } from "@cello/domain/milestone"
import { defaultStatus, isLiveStatus, liveStatuses } from "@cello/domain/status"
import { parseTaskKey } from "@cello/domain/taskKey"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import type { SqlError } from "effect/sql/SqlError"
import * as Commands from "../commands/Commands.ts"
import * as EventStore from "../events/EventStore.ts"
import { newId } from "../persistence/ids.ts"
import { selectStatuses, selectTasks } from "../persistence/rows.ts"
import { place } from "../position/placement.ts"
import { placed, requireText } from "../validation.ts"

/** Neighbor task ids: `before` sits right above the task in its column, `after` right below. */
interface Neighbors {
  readonly before?: string | null
  readonly after?: string | null
}

export interface CreateTask extends Neighbors {
  readonly commandId: string
  readonly projectId: string
  readonly title: string
  readonly description?: string
  readonly statusId?: string
  readonly priority?: Priority
  readonly labelIds?: ReadonlyArray<string>
  /** An open milestone of the same project (CEL-113). */
  readonly milestoneId?: string | null
  readonly dueDate?: string | null
  readonly parentId?: string | null
}

export interface UpdateTask {
  readonly commandId: string
  readonly id: string
  readonly expectedVersion: number
  readonly title?: string
  readonly description?: string
  readonly priority?: Priority
  readonly dueDate?: string | null
  readonly parentId?: string | null
}

export interface MoveTask extends Neighbors {
  readonly commandId: string
  readonly id: string
  readonly expectedVersion?: number
  readonly statusId: string
}

export interface SetTaskLabels {
  readonly commandId: string
  readonly id: string
  readonly expectedVersion?: number
  readonly add: ReadonlyArray<string>
  readonly remove: ReadonlyArray<string>
}

export interface SetTaskMilestone {
  readonly commandId: string
  readonly id: string
  readonly expectedVersion?: number
  /** null takes it out of its milestone. */
  readonly milestoneId: string | null
}

type ById = { readonly commandId: string; readonly id: string }
type Write<E> = Effect.Effect<Commands.Written<Task>, E, Caller>

export class TaskService extends Context.Service<TaskService, {
  readonly create: (input: CreateTask) => Write<NotFound | Invalid>
  readonly update: (input: UpdateTask) => Write<NotFound | Invalid | VersionConflict>
  readonly move: (input: MoveTask) => Write<NotFound | Invalid | VersionConflict>
  readonly setLabels: (input: SetTaskLabels) => Write<NotFound | Invalid | VersionConflict>
  /**
   * Puts the task in a milestone (CEL-113), at most one, or takes it out (null). Only an open milestone
   * of the task's own project.
   */
  readonly setMilestone: (input: SetTaskMilestone) => Write<NotFound | Invalid | VersionConflict>
  readonly archive: (input: ById) => Write<NotFound | Invalid>
  readonly unarchive: (input: ById) => Write<NotFound | Invalid>
  readonly history: (id: string) => Effect.Effect<ReadonlyArray<CelloEvent>, NotFound>
  /** A task by its key ("CEL-3"), archived ones included. */
  readonly byKey: (key: string) => Effect.Effect<Task, NotFound>
  /**
   * For another service's command: activity on a task that isn't a change to its fields (a comment
   * added, edited or deleted). Records the caller and the time as its last change, with a new version,
   * inside that command's transaction. No task event (the command's own event is the change). Returns the task as it is now.
   */
  readonly touchWithin: (context: Commands.WriteContext, taskId: string) => Effect.Effect<Task, NotFound | SqlError>
  /**
   * For another service's command (a column's delete, CEL-234): puts the task at `position` in `statusId`,
   * with its version bumped and one task.moved carrying `because`. The caller has checked the column.
   */
  readonly moveWithin: (
    context: Commands.WriteContext,
    taskId: string,
    to: { readonly statusId: string; readonly position: string; readonly because: "status.deleted" },
  ) => Effect.Effect<Task, NotFound | SqlError>
}>()("cello/TaskService") {}

/** Fields `task.update` can change, and their columns. */
const EDITABLE = {
  title: "title",
  description: "description",
  priority: "priority",
  dueDate: "due_date",
  parentId: "parent_id",
} as const
type Editable = keyof typeof EDITABLE
const EDITABLE_FIELDS: ReadonlyArray<Editable> = ["title", "description", "priority", "dueDate", "parentId"]
/** Columns a task change writes through `bump`: the editable ones, and what a move, an archive or a milestone change sets. */
type TaskColumns = {
  readonly [Column in (typeof EDITABLE)[Editable] | "status_id" | "position" | "milestone_id" | "archived_at"]?: string | number | null
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const commands = yield* Commands.Commands
  const store = yield* EventStore.EventStore

  const load = (id: string) =>
    selectTasks(sql, sql`t.id = ${id}`).pipe(
      Effect.flatMap((rows) => rows[0] ? Effect.succeed(rows[0]) : Effect.fail(new NotFound({ entity: "task", id }))),
    )

  const loadByKey = (key: string) =>
    Effect.gen(function* () {
      const parsed = parseTaskKey(key)
      if (!parsed) return yield* new NotFound({ entity: "task", id: key })
      const rows = yield* selectTasks(sql, sql`p.key = ${parsed.projectKey} AND t.number = ${parsed.number}`)
      return rows[0] ?? (yield* new NotFound({ entity: "task", id: key }))
    })

  const workspaceOf = (projectId: string) =>
    sql<{ workspace_id: string }>`SELECT workspace_id FROM projects WHERE id = ${projectId}`.pipe(
      Effect.flatMap((rows) =>
        rows[0] ? Effect.succeed(rows[0].workspace_id) : Effect.fail(new NotFound({ entity: "project", id: projectId }))
      ),
    )

  /** A column of the workspace. A deleted one (CEL-234) is refused, naming the live ones. */
  const requireStatus = (workspaceId: string, statusId: string) =>
    Effect.gen(function* () {
      const statuses = yield* selectStatuses(sql, sql`s.workspace_id = ${workspaceId}`)
      const found = statuses.find((s) => s.id === statusId)
      if (!found) return yield* new NotFound({ entity: "status", id: statusId })
      if (isLiveStatus(found)) return
      const live = liveStatuses(statuses).map((s) => s.name).join(", ")
      return yield* new Invalid({ field: "statusId", reason: `${found.name} was deleted. Columns: ${live}` })
    })

  /** Where a task goes when nobody names a column: @cello/domain/status's rule. */
  const defaultStatusOf = (workspaceId: string) =>
    selectStatuses(sql, sql`s.workspace_id = ${workspaceId}`).pipe(Effect.map((statuses) => defaultStatus(statuses)!.id))

  /** Live labels of the task's own project (CEL-80): another project's label is refused, not just missing. */
  const requireLabels = (projectId: string, labelIds: ReadonlyArray<string>) =>
    Effect.forEach(labelIds, (id) =>
      sql<{ project_id: string; name: string; label_key: string; task_key: string }>`
        SELECT l.project_id, l.name, lp.key AS label_key, tp.key AS task_key
        FROM labels l JOIN projects lp ON lp.id = l.project_id JOIN projects tp ON tp.id = ${projectId}
        WHERE l.id = ${id} AND l.archived_at IS NULL`.pipe(
        Effect.flatMap(([label]): Effect.Effect<void, NotFound | Invalid> => {
          if (!label) return Effect.fail(new NotFound({ entity: "label", id }))
          if (label.project_id === projectId) return Effect.void
          return Effect.fail(new Invalid({
            field: "labels",
            reason: `"${label.name}" is a label of ${label.label_key}, not ${label.task_key}: each project has its own labels`,
          }))
        }),
      ), { discard: true })

  /**
   * A milestone a task can join (CEL-113): one of the task's own project (another project's is refused,
   * not just missing), and open: a closed milestone is done, so nothing new goes in it.
   */
  const requireMilestone = (projectId: string, milestoneId: string) =>
    sql<{ project_id: string; name: string; state: string; milestone_key: string; task_key: string }>`
      SELECT m.project_id, m.name, m.state, mp.key AS milestone_key, tp.key AS task_key
      FROM milestones m JOIN projects mp ON mp.id = m.project_id JOIN projects tp ON tp.id = ${projectId}
      WHERE m.id = ${milestoneId}`.pipe(
      Effect.flatMap(([milestone]): Effect.Effect<void, NotFound | Invalid> => {
        if (!milestone) return Effect.fail(new NotFound({ entity: "milestone", id: milestoneId }))
        if (milestone.project_id !== projectId) {
          return Effect.fail(new Invalid({
            field: "milestone",
            reason: `"${milestone.name}" is a milestone of ${milestone.milestone_key}, not ${milestone.task_key}: each project has its own milestones`,
          }))
        }
        if (milestone.state === "closed") {
          return Effect.fail(new Invalid({
            field: "milestone",
            reason: closedMilestoneReason(milestone.name),
          }))
        }
        return Effect.void
      }),
    )

  /** A parent must be another task in the same project, and not one of the task's own descendants. */
  const requireParent = (projectId: string, selfId: string | null, parentId: string) =>
    Effect.gen(function* () {
      if (parentId === selfId) return yield* new Invalid({ field: "parentId", reason: "a task can't be its own parent" })
      let cursor: string | null = parentId
      let first = true
      while (cursor !== null) {
        const rows: ReadonlyArray<{ project_id: string; parent_id: string | null }> = yield* sql<{
          project_id: string
          parent_id: string | null
        }>`SELECT project_id, parent_id FROM tasks WHERE id = ${cursor}`
        const row = rows[0]
        if (!row) return yield* new NotFound({ entity: "task", id: cursor })
        if (first && row.project_id !== projectId) {
          return yield* new Invalid({ field: "parentId", reason: "the parent must be in the same project" })
        }
        if (cursor === selfId) return yield* new Invalid({ field: "parentId", reason: "that would make a loop" })
        first = false
        cursor = row.parent_id
      }
    })

  const column = (projectId: string, statusId: string) =>
    sql<{ id: string; position: string }>`
      SELECT id, position FROM tasks WHERE project_id = ${projectId} AND status_id = ${statusId}`

  /**
   * Fails with VersionConflict when the task changed after `expected`, naming who changed it last. The
   * human's own newer changes don't count for the human: quick successive edits from the board carry the
   * version from before the previous edit landed. A CLI source's do: two threads of one tool share an
   * actor (CEL-232), so skipping them would let one silently overwrite the other (CEL-235).
   */
  const checkVersion = (task: Task, expected: number | undefined, caller: Caller["Service"]) =>
    Effect.gen(function* () {
      if (expected === undefined || expected === task.version) return
      const rows = yield* sql<{ name: string }>`
        SELECT a.name FROM events e JOIN actors a ON a.id = e.actor_id
        WHERE e.entity_id = ${task.id}
          AND json_extract(e.payload, '$.version') > ${expected}
          ${caller.source === null ? sql`AND e.actor_id != ${caller.actorId}` : sql``}
        ORDER BY e.seq DESC LIMIT 1`
      if (rows.length === 0) return
      return yield* new VersionConflict({
        entity: "task",
        id: task.id,
        currentVersion: task.version,
        changedBy: rows[0]?.name ?? "someone",
      })
    })

  /** Writes changed columns, bumps the version and records who changed it: every task change goes through here. */
  const bump = (task: Task, { now, caller }: Pick<Commands.WriteContext, "now" | "caller">, columns: TaskColumns) =>
    sql`UPDATE tasks SET ${sql.update({
      ...columns,
      version: task.version + 1,
      updated_at: now,
      updated_by_actor_id: caller.actorId,
    })} WHERE id = ${task.id}`

  const create = Effect.fn("TaskService.create")(function* (input: CreateTask) {
    const title = yield* requireText("title", input.title)
    return yield* commands.write({ commandId: input.commandId, rpc: "task.create" }, ({ now, caller, emit }) =>
      Effect.gen(function* () {
        const workspaceId = yield* workspaceOf(input.projectId)
        const statusId = input.statusId ?? (yield* defaultStatusOf(workspaceId))
        if (input.statusId !== undefined) yield* requireStatus(workspaceId, statusId)
        const labelIds = [...new Set(input.labelIds ?? [])]
        yield* requireLabels(input.projectId, labelIds)
        const parentId = input.parentId ?? null
        if (parentId !== null) yield* requireParent(input.projectId, null, parentId)
        const milestoneId = input.milestoneId ?? null
        if (milestoneId !== null) yield* requireMilestone(input.projectId, milestoneId)
        const { position } = yield* placed(place(yield* column(input.projectId, statusId), input))

        const numbers = yield* sql<{ number: number }>`
          UPDATE projects SET next_task_number = next_task_number + 1 WHERE id = ${input.projectId}
          RETURNING next_task_number - 1 AS number`
        const id = newId(now)
        yield* sql`INSERT INTO tasks (id, project_id, number, title, description, status_id, priority, position, due_date,
                                      parent_id, milestone_id, created_by_actor_id, updated_by_actor_id, version, created_at, updated_at)
          VALUES (${id}, ${input.projectId}, ${numbers[0]!.number}, ${title}, ${input.description ?? ""}, ${statusId},
                  ${input.priority ?? 0}, ${position}, ${input.dueDate ?? null}, ${parentId}, ${milestoneId}, ${caller.actorId},
                  ${caller.actorId}, 1, ${now}, ${now})`
        yield* Effect.forEach(labelIds, (labelId) =>
          sql`INSERT INTO task_labels (task_id, label_id, created_at) VALUES (${id}, ${labelId}, ${now})`, { discard: true })
        const task = yield* load(id)
        yield* emit({ type: "task.created", task }, { workspaceId, projectId: task.projectId })
        return task
      }))
  })

  const update = Effect.fn("TaskService.update")(function* (input: UpdateTask) {
    const next: Partial<Pick<Task, Editable>> = {
      ...(input.title === undefined ? {} : { title: yield* requireText("title", input.title) }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
      ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
    }
    return yield* commands.write({ commandId: input.commandId, rpc: "task.update" }, (context) =>
      Effect.gen(function* () {
        const { emit } = context
        const current = yield* load(input.id)
        yield* checkVersion(current, input.expectedVersion, context.caller)
        const fields = EDITABLE_FIELDS.filter((f) => next[f] !== undefined && next[f] !== current[f])
        if (fields.length === 0) return current
        if (fields.includes("parentId") && next.parentId !== undefined && next.parentId !== null) {
          yield* requireParent(current.projectId, current.id, next.parentId)
        }
        const before = Object.fromEntries(fields.map((f) => [f, current[f]]))
        const after = Object.fromEntries(fields.map((f) => [f, next[f]]))
        const workspaceId = yield* workspaceOf(current.projectId)
        yield* bump(current, context, Object.fromEntries(fields.map((f) => [EDITABLE[f], next[f]])))
        yield* emit(
          { type: "task.updated", id: current.id, before, after, version: current.version + 1 },
          { workspaceId, projectId: current.projectId },
        )
        return yield* load(current.id)
      }))
  })

  /** Moves `current` inside the running command. */
  const moveIn = (
    context: Commands.WriteContext,
    current: Task,
    to: Neighbors & { readonly statusId: string },
  ) =>
    Effect.gen(function* () {
      const workspaceId = yield* workspaceOf(current.projectId)
      yield* requireStatus(workspaceId, to.statusId)
      const sameColumn = to.statusId === current.statusId
      const { position, unchanged } = yield* placed(
        place(yield* column(current.projectId, to.statusId), {
          self: sameColumn ? current : undefined,
          before: to.before,
          after: to.after,
        }),
      )
      if (sameColumn && unchanged) return current
      return yield* writeMove(context, workspaceId, current, to.statusId, position)
    })

  /** Writes a task's new column and position and its task.moved: every move goes through here. */
  const writeMove = (
    context: Commands.WriteContext,
    workspaceId: string,
    current: Task,
    statusId: string,
    position: string,
    because?: "status.deleted",
  ) =>
    Effect.gen(function* () {
      yield* bump(current, context, { status_id: statusId, position })
      const task = yield* load(current.id)
      yield* context.emit(
        {
          type: "task.moved",
          id: task.id,
          from: { statusId: current.statusId, position: current.position },
          to: { statusId: task.statusId, position: task.position },
          version: task.version,
          task,
          ...(because ? { because } : {}),
        },
        { workspaceId, projectId: task.projectId },
      )
      return task
    })

  const move = Effect.fn("TaskService.move")(function* (input: MoveTask) {
    return yield* commands.write({ commandId: input.commandId, rpc: "task.move" }, (context) =>
      Effect.gen(function* () {
        const current = yield* load(input.id)
        yield* checkVersion(current, input.expectedVersion, context.caller)
        return yield* moveIn(context, current, input)
      }))
  })

  const setLabels = Effect.fn("TaskService.setLabels")(function* (input: SetTaskLabels) {
    if (input.add.some((id) => input.remove.includes(id))) {
      return yield* new Invalid({ field: "add", reason: "a label can't be added and removed at once" })
    }
    return yield* commands.write({ commandId: input.commandId, rpc: "task.setLabels" }, (context) =>
      Effect.gen(function* () {
        const { now, emit } = context
        const current = yield* load(input.id)
        yield* checkVersion(current, input.expectedVersion, context.caller)
        const workspaceId = yield* workspaceOf(current.projectId)
        const added = [...new Set(input.add)].filter((id) => !current.labelIds.includes(id))
        const removed = [...new Set(input.remove)].filter((id) => current.labelIds.includes(id))
        if (added.length === 0 && removed.length === 0) return current
        yield* requireLabels(current.projectId, added)
        yield* Effect.forEach(added, (labelId) =>
          sql`INSERT INTO task_labels (task_id, label_id, created_at) VALUES (${current.id}, ${labelId}, ${now})`, {
          discard: true,
        })
        yield* Effect.forEach(removed, (labelId) =>
          sql`DELETE FROM task_labels WHERE task_id = ${current.id} AND label_id = ${labelId}`, { discard: true })
        yield* bump(current, context, {})
        yield* emit(
          { type: "task.labels_changed", id: current.id, added, removed, version: current.version + 1 },
          { workspaceId, projectId: current.projectId },
        )
        return yield* load(current.id)
      }))
  })

  const setMilestone = Effect.fn("TaskService.setMilestone")(function* (input: SetTaskMilestone) {
    return yield* commands.write({ commandId: input.commandId, rpc: "task.setMilestone" }, (context) =>
      Effect.gen(function* () {
        const current = yield* load(input.id)
        yield* checkVersion(current, input.expectedVersion, context.caller)
        const before = current.milestoneId ?? null
        if (before === input.milestoneId) return current
        if (input.milestoneId !== null) yield* requireMilestone(current.projectId, input.milestoneId)
        yield* bump(current, context, { milestone_id: input.milestoneId })
        yield* context.emit(
          { type: "task.milestone_changed", id: current.id, version: current.version + 1, before, after: input.milestoneId },
          { workspaceId: yield* workspaceOf(current.projectId), projectId: current.projectId },
        )
        return yield* load(current.id)
      }))
  })

  const setArchived = (rpc: "task.archive" | "task.unarchive", archived: boolean) =>
    Effect.fn(`TaskService.${archived ? "archive" : "unarchive"}`)(function* (input: ById) {
      return yield* commands.write({ commandId: input.commandId, rpc }, (context) =>
        Effect.gen(function* () {
          const { now, emit } = context
          const current = yield* load(input.id)
          if ((current.archivedAt !== null) === archived) return current
          const workspaceId = yield* workspaceOf(current.projectId)
          yield* bump(current, context, { archived_at: archived ? now : null })
          yield* emit(
            { type: archived ? "task.archived" : "task.unarchived", id: current.id, version: current.version + 1 },
            { workspaceId, projectId: current.projectId },
          )
          return yield* load(current.id)
        }))
    })

  const history = Effect.fn("TaskService.history")(function* (id: string) {
    yield* load(id).pipe(Effect.catchTag("SqlError", Effect.die))
    return yield* store.history(id)
  })

  const byKey = Effect.fn("TaskService.byKey")(function* (key: string) {
    return yield* loadByKey(key)
  }, Effect.catchTag("SqlError", Effect.die))

  const touchWithin = (context: Commands.WriteContext, taskId: string) =>
    Effect.flatMap(load(taskId), (current) => Effect.andThen(bump(current, context, {}), load(taskId)))

  const moveWithin: TaskService["Service"]["moveWithin"] = (context, taskId, to) =>
    Effect.gen(function* () {
      const current = yield* load(taskId)
      return yield* writeMove(context, yield* workspaceOf(current.projectId), current, to.statusId, to.position, to.because)
    })

  return TaskService.of({
    touchWithin,
    moveWithin,
    byKey,
    create,
    update,
    move,
    setLabels,
    setMilestone,
    archive: setArchived("task.archive", true),
    unarchive: setArchived("task.unarchive", false),
    history,
  })
})

export const layer = Layer.effect(TaskService, make)
