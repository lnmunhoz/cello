// Statuses: the workspace's board columns, shared by its projects. Columns are custom (CEL-234): created,
// changed and soft-deleted here, by the rules in @cello/domain/status.
import type { KnownStatusCategory, Status, Task } from "@cello/contract/entities"
import { Invalid, NotFound } from "@cello/contract/errors"
import type { StatusPatch } from "@cello/contract/events"
import type { Caller } from "@cello/contract/rpcs"
import { positionsAfter } from "@cello/domain/position"
import { deleteRefusal, hideRefusal, isLiveStatus, kindChangeRefusal, type Refusal } from "@cello/domain/status"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import type { Mutable } from "effect/Types"
import * as Commands from "../commands/Commands.ts"
import { newId } from "../persistence/ids.ts"
import { selectStatuses, selectTasks } from "../persistence/rows.ts"
import { place } from "../position/placement.ts"
import * as TaskService from "../task/TaskService.ts"
import { placed, requireColor, requireText } from "../validation.ts"

export interface CreateStatus {
  readonly commandId: string
  readonly workspaceId: string
  readonly name: string
  readonly color: string
  /** Active (`started`) when left out. */
  readonly category?: KnownStatusCategory
  readonly hidden?: boolean
  readonly before?: string | null
  readonly after?: string | null
}

export interface UpdateStatus {
  readonly commandId: string
  readonly id: string
  readonly name?: string
  readonly color?: string
  readonly category?: KnownStatusCategory
  readonly hidden?: boolean
  /** The status that should sit right before this one. */
  readonly before?: string | null
  /** The status that should sit right after this one. */
  readonly after?: string | null
}

export interface DeleteStatus {
  readonly commandId: string
  readonly id: string
  /** Where its tasks go; may be left out only when it has none. */
  readonly moveTo?: string
}

type Write = Effect.Effect<Commands.Written<Status>, NotFound | Invalid, Caller>

export class StatusService extends Context.Service<StatusService, {
  readonly create: (input: CreateStatus) => Write
  readonly update: (input: UpdateStatus) => Write
  /** Moves its tasks to the end of `moveTo` (one task.moved each), then marks it deleted. */
  readonly delete: (input: DeleteStatus) => Write
}>()("cello/StatusService") {}

const refuse = (refusal: Refusal | null) => refusal ? Effect.fail(new Invalid(refusal)) : Effect.void

/** The fields `status.update` can change, in the order the event lists them. */
const STATUS_FIELDS: ReadonlyArray<keyof typeof StatusPatch.Type> = ["name", "category", "color", "hidden", "position"]

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const commands = yield* Commands.Commands
  const tasks = yield* TaskService.TaskService

  const load = (id: string) =>
    selectStatuses(sql, sql`s.id = ${id}`).pipe(
      Effect.flatMap((rows) => rows[0] ? Effect.succeed(rows[0]) : Effect.fail(new NotFound({ entity: "status", id }))),
    )

  /** A column nobody deleted: a deleted one can't be changed. */
  const loadLive = (id: string) =>
    load(id).pipe(Effect.flatMap((s) => isLiveStatus(s) ? Effect.succeed(s) : Effect.fail(new NotFound({ entity: "status", id }))))

  const liveOf = (workspaceId: string) => selectStatuses(sql, sql`s.workspace_id = ${workspaceId} AND s.deleted_at IS NULL`)

  /** Live names are unique in the workspace ignoring case, as the database's index says. */
  const ensureNameFree = (workspaceId: string, name: string, exceptId: string | null) =>
    sql<{ id: string }>`
      SELECT id FROM statuses WHERE workspace_id = ${workspaceId} AND deleted_at IS NULL
        AND lower(trim(name)) = lower(trim(${name})) AND id != ${exceptId ?? ""}`.pipe(
      Effect.flatMap((rows) => rows[0] ? Effect.fail(new Invalid({ field: "name", reason: `${name} is already a status` })) : Effect.void),
    )

  const create = Effect.fn("StatusService.create")(function* (input: CreateStatus) {
    const name = yield* requireText("name", input.name)
    const color = yield* requireColor("color", input.color)
    return yield* commands.write({ commandId: input.commandId, rpc: "status.create" }, ({ now, emit }) =>
      Effect.gen(function* () {
        const found = yield* sql<{ id: string }>`SELECT id FROM workspaces WHERE id = ${input.workspaceId}`
        if (!found[0]) return yield* new NotFound({ entity: "workspace", id: input.workspaceId })
        yield* ensureNameFree(input.workspaceId, name, null)
        const { position } = yield* placed(place(yield* liveOf(input.workspaceId), input))
        const id = newId(now)
        yield* sql`INSERT INTO statuses (id, workspace_id, name, category, position, color, hidden, created_at, updated_at)
          VALUES (${id}, ${input.workspaceId}, ${name}, ${input.category ?? "started"}, ${position}, ${color},
                  ${input.hidden ? 1 : 0}, ${now}, ${now})`
        const status = yield* load(id)
        yield* emit({ type: "status.created", status }, { workspaceId: status.workspaceId, projectId: null })
        return status
      }))
  })

  const update = Effect.fn("StatusService.update")(function* (input: UpdateStatus) {
    const name = input.name === undefined ? undefined : yield* requireText("name", input.name)
    const color = input.color === undefined ? undefined : yield* requireColor("color", input.color)
    const moving = input.before !== undefined || input.after !== undefined

    return yield* commands.write({ commandId: input.commandId, rpc: "status.update" }, ({ now, emit }) =>
      Effect.gen(function* () {
        const current = yield* loadLive(input.id)
        const live = yield* liveOf(current.workspaceId)
        const next: Mutable<typeof StatusPatch.Type> = {}
        if (name !== undefined && name !== current.name) {
          yield* ensureNameFree(current.workspaceId, name, current.id)
          next.name = name
        }
        if (input.category !== undefined && input.category !== current.category) {
          yield* refuse(kindChangeRefusal(live, current.id, input.category))
          next.category = input.category
        }
        if (color !== undefined && color !== current.color) next.color = color
        if (input.hidden !== undefined && input.hidden !== current.hidden) {
          yield* refuse(hideRefusal(live, current.id, input.hidden))
          next.hidden = input.hidden
        }
        if (moving) {
          const { position, unchanged } = yield* placed(place(live, { self: current, before: input.before, after: input.after }))
          if (!unchanged) next.position = position
        }
        const fields = STATUS_FIELDS.filter((f) => next[f] !== undefined)
        if (fields.length === 0) return current

        const before = Object.fromEntries(fields.map((f) => [f, current[f]]))
        const columns = { ...next, ...(next.hidden === undefined ? {} : { hidden: next.hidden ? 1 : 0 }) }
        yield* sql`UPDATE statuses SET ${sql.update({ ...columns, updated_at: now })} WHERE id = ${current.id}`
        yield* emit(
          { type: "status.updated", id: current.id, before, after: next },
          { workspaceId: current.workspaceId, projectId: null },
        )
        return yield* load(current.id)
      }))
  })

  const remove = Effect.fn("StatusService.delete")(function* (input: DeleteStatus) {
    return yield* commands.write({ commandId: input.commandId, rpc: "status.delete" }, (context) =>
      Effect.gen(function* () {
        const current = yield* loadLive(input.id)
        const moveTo = input.moveTo ?? null
        // Every task in it, in every project of the workspace, archived ones too.
        const moving = yield* selectTasks(sql, sql`t.status_id = ${current.id}`)
        yield* refuse(deleteRefusal(yield* liveOf(current.workspaceId), current.id, moveTo, moving.length))

        // Per project, after the target's last task (archived ones count), in the order they had.
        const byProject = new Map<string, Task[]>()
        for (const t of moving) byProject.set(t.projectId, [...(byProject.get(t.projectId) ?? []), t])
        for (const [projectId, group] of byProject) {
          const last = yield* sql<{ position: string | null }>`
            SELECT MAX(position) AS position FROM tasks WHERE project_id = ${projectId} AND status_id = ${moveTo}`
          const ordered = group.sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0))
          const positions = positionsAfter(last[0]?.position ?? null, ordered.length)
          yield* Effect.forEach(ordered, (t, i) =>
            tasks.moveWithin(context, t.id, { statusId: moveTo!, position: positions[i]!, because: "status.deleted" }), { discard: true })
        }

        yield* sql`UPDATE statuses SET deleted_at = ${context.now}, updated_at = ${context.now} WHERE id = ${current.id}`
        yield* context.emit({ type: "status.deleted", id: current.id, movedTo: moveTo }, { workspaceId: current.workspaceId, projectId: null })
        return yield* load(current.id)
      }))
  })

  return StatusService.of({ create, update, delete: remove })
})

export const layer = Layer.effect(StatusService, make)
