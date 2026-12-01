// Tasks by key and by name, for the CLI's task commands and Cello chat (CEL-153). Every name resolves first
// (reads only), so a name that matches nothing fails before anything is written. Each write RPC gets its own
// command id from `ids(item, rpc)`: the server keeps one receipt per id, so two RPCs sharing one would lose
// the second. A batch runs its items in order and stops at the first write that fails; the outcome says
// which ids were sent, which committed and what failed.
import { CelloClient, newCommandId } from "@cello/client/client"
import type { Comment, ProjectRef, Task } from "@cello/contract/entities"
import { Invalid, type NotFound, VersionConflict } from "@cello/contract/errors"
import type { EvidenceFile } from "@cello/contract/rpcs"
import type { TaskGraph } from "@cello/contract/links"
import type { ProjectContext, TaskDetail, TaskList } from "@cello/contract/views"
import { milestoneNamed } from "@cello/domain/milestone"
import { findNamed, type NameProblem, priorityOf } from "@cello/domain/names"
import { liveStatuses } from "@cello/domain/status"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import type { RpcClientError } from "effect/rpc/RpcClientError"

export type WriteRpc = "create" | "update" | "labels" | "milestone" | "move" | "comment" | "archive"

/** The command id for one RPC of one item. */
export type CommandIds = (item: number, rpc: WriteRpc) => string

export const commandIds = {
  /** `<base>:<item>:<rpc>`: chat's base is its tool call, so an SDK replay of that call writes nothing twice. */
  fromBase: (base: string): CommandIds => (item, rpc) => `${base}:${item}:${rpc}`,
  /** A new id for every RPC: the CLI's. */
  fresh: (() => newCommandId()) as CommandIds,
}

/** Names that matched nothing, found before anything was written; each caller words them. */
export class NamesNotFound extends Data.TaggedError("NamesNotFound")<{
  readonly projectKey: string
  readonly problems: ReadonlyArray<NameProblem>
}> {}

/** The board's refusals before anything is written, names that matched nothing, and a lost connection. */
export type ReadError = NotFound | Invalid | NamesNotFound | RpcClientError
type WriteError = NotFound | Invalid | VersionConflict

const isWriteError = <E>(error: E): error is Extract<E, WriteError> =>
  Predicate.isTagged(error, "NotFound") || Predicate.isTagged(error, "Invalid") || Predicate.isTagged(error, "VersionConflict")

/** The write that stopped a batch: its item, its RPC and why. */
export interface Failure {
  readonly item: number
  readonly rpc: WriteRpc
  readonly error: WriteError
}

/** `result` holds the items done before `failed`; the ones after it never ran. */
export interface Outcome<A> {
  readonly result: A
  readonly used: ReadonlyArray<string>
  readonly committed: ReadonlyArray<string>
  readonly failed: Failure | null
}

export interface Written<A> {
  readonly result: A
  readonly seq: number | null
}

/** A task key and the version a preview showed: a change made since is refused. */
export type Versions = Readonly<Record<string, number>>

export interface CreateItem {
  readonly title: string
  readonly description?: string
  readonly column?: string
  readonly priority?: string
  readonly labels?: ReadonlyArray<string>
  /** `none` for no milestone. */
  readonly milestone?: string
  /** A task key. */
  readonly parent?: string
}

export interface ChangeItem {
  readonly key: string
  readonly title?: string
  readonly description?: string
  readonly priority?: string
  readonly addLabels?: ReadonlyArray<string>
  readonly removeLabels?: ReadonlyArray<string>
  /** `none` takes it out of its milestone. */
  readonly milestone?: string
  readonly column?: string
}

/** One item of `change`: the task as read before, and each write, null when not sent. */
export interface Changed {
  readonly detail: TaskDetail
  readonly update: Written<Task> | null
  readonly labels: Written<Task> | null
  readonly milestone: Written<Task> | null
  readonly moved: Written<Task> | null
}

class Stopped extends Data.TaggedError("Stopped")<{ readonly failure: Failure }> {}

/** Collects names that match nothing, so all of them are reported at once. */
const nameChecker = () => {
  const problems: NameProblem[] = []
  const found = <T>(match: { readonly found: T } | { readonly problem: NameProblem }): T => {
    if ("found" in match) return match.found
    problems.push(match.problem)
    return undefined as T
  }
  return { problems, found }
}

/** The ids a call sends and commits; `write` sends one RPC under its id, `stopOn` turns a board refusal into Stopped. */
const recorder = (ids: CommandIds) => {
  const used: string[] = []
  const committed: string[] = []
  const stopOn = <A, E, R>(item: number, rpc: WriteRpc, effect: Effect.Effect<A, E, R>) =>
    Effect.catchIf(effect, isWriteError, (error) => Effect.fail(new Stopped({ failure: { item, rpc, error } })))
  const write = <A, E, R>(item: number, rpc: WriteRpc, call: (commandId: string) => Effect.Effect<A, E, R>) => {
    const commandId = ids(item, rpc)
    used.push(commandId)
    return stopOn(item, rpc, Effect.tap(call(commandId), () => Effect.sync(() => committed.push(commandId))))
  }
  /** Runs `one` for each item in order, until one stops. */
  const batch = <I, A, E, R>(items: ReadonlyArray<I>, one: (item: I, index: number) => Effect.Effect<A, E | Stopped, R>) =>
    Effect.gen(function* () {
      const done: A[] = []
      for (const [index, item] of items.entries()) {
        const step = yield* one(item, index).pipe(
          Effect.map((value) => ({ value })),
          Effect.catchIf((error): error is Stopped => error instanceof Stopped, (stopped) => Effect.succeed({ failure: stopped.failure })),
        )
        if ("failure" in step) return { result: done, used, committed, failed: step.failure } satisfies Outcome<A[]>
        done.push(step.value)
      }
      return { result: done, used, committed, failed: null } satisfies Outcome<A[]>
    })
  return { write, stopOn, batch }
}

export class TaskActions extends Context.Service<TaskActions, {
  readonly list: (input: {
    readonly project: ProjectRef
    readonly column?: string
    readonly label?: string
    readonly milestone?: string
    readonly priority?: string
    readonly limit?: number
  }) => Effect.Effect<{ list: TaskList; tasks: ReadonlyArray<Task>; total: number; truncated: boolean }, ReadError>
  readonly get: (key: string, options?: { readonly related?: boolean }) => Effect.Effect<{ detail: TaskDetail; related: TaskGraph | null }, ReadError>
  readonly create: (
    ids: CommandIds,
    input: { readonly project: ProjectRef; readonly items: ReadonlyArray<CreateItem> },
  ) => Effect.Effect<Outcome<ReadonlyArray<Written<Task>>> & { readonly context: ProjectContext }, ReadError>
  readonly change: (
    ids: CommandIds,
    input: { readonly items: ReadonlyArray<ChangeItem>; readonly expect?: Versions },
  ) => Effect.Effect<Outcome<ReadonlyArray<Changed>>, ReadError>
  readonly comment: (
    ids: CommandIds,
    input: { readonly key: string; readonly body: string; readonly files?: ReadonlyArray<EvidenceFile> },
  ) => Effect.Effect<Outcome<Written<Comment> | null>, ReadError>
  readonly archive: (ids: CommandIds, input: { readonly keys: ReadonlyArray<string> }) => Effect.Effect<Outcome<ReadonlyArray<Written<Task>>>, ReadError>
}>()("cello/TaskActions") {
  static readonly layer: Layer.Layer<TaskActions, never, CelloClient> = Layer.effect(TaskActions, Effect.gen(function* () {
    const client = yield* CelloClient

    const list = Effect.fn("TaskActions.list")(function* (input: Parameters<TaskActions["Service"]["list"]>[0]) {
      const found = yield* client["task.list"]({
        project: input.project,
        ...(input.column === undefined ? {} : { status: input.column }),
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.milestone === undefined ? {} : { milestone: input.milestone }),
      })
      const priority = input.priority === undefined ? undefined : priorityOf(input.priority)
      if (priority !== undefined && "problem" in priority) return yield* new NamesNotFound({ projectKey: found.project.key, problems: [priority.problem] })
      const tasks = priority === undefined ? found.tasks : found.tasks.filter((t) => t.priority === priority.found)
      const limit = input.limit ?? tasks.length
      return { list: found, tasks: tasks.slice(0, limit), total: tasks.length, truncated: tasks.length > limit }
    })

    const get = Effect.fn("TaskActions.get")(function* (key: string, options?: { readonly related?: boolean }) {
      const detail = yield* client["task.get"]({ key })
      const related = options?.related ? yield* client["task.related"]({ key, depth: 1 }) : null
      return { detail, related }
    })

    const create = Effect.fn("TaskActions.create")(function* (ids: CommandIds, input: { readonly project: ProjectRef; readonly items: ReadonlyArray<CreateItem> }) {
      const context = yield* client["context"]({ project: input.project })
      const names = nameChecker()
      const resolved = input.items.map((item) => ({
        status: item.column === undefined ? undefined : names.found(findNamed("status", liveStatuses(context.statuses), item.column)),
        labels: (item.labels ?? []).map((name) => names.found(findNamed("label", context.labels, name))),
        milestone: item.milestone === undefined ? undefined : names.found(milestoneNamed(context.milestones, item.milestone, true)),
        priority: item.priority === undefined ? undefined : names.found(priorityOf(item.priority)),
      }))
      if (names.problems.length) return yield* new NamesNotFound({ projectKey: context.project.key, problems: names.problems })
      const parents = yield* Effect.forEach(input.items, (item) =>
        item.parent === undefined ? Effect.succeed(undefined) : Effect.map(client["task.get"]({ key: item.parent }), (d) => d.task))
      const run = recorder(ids)
      const outcome = yield* run.batch(input.items, (item, i) => {
        const { status, labels, milestone, priority } = resolved[i]!
        const parent = parents[i]
        return run.write(i, "create", (commandId) =>
          client["task.create"]({
            commandId,
            projectId: context.project.id,
            title: item.title,
            ...(item.description === undefined ? {} : { description: item.description }),
            ...(status ? { statusId: status.id } : {}),
            ...(priority === undefined ? {} : { priority }),
            ...(labels.length ? { labelIds: labels.map((l) => l.id) } : {}),
            ...(milestone ? { milestoneId: milestone.id } : {}),
            ...(parent ? { parentId: parent.id } : {}),
          }))
      })
      return { ...outcome, context }
    })

    const change = Effect.fn("TaskActions.change")(function* (ids: CommandIds, input: { readonly items: ReadonlyArray<ChangeItem>; readonly expect?: Versions }) {
      const details = yield* Effect.forEach(input.items, (item) => client["task.get"]({ key: item.key }))
      // Every task is read before the first write, so a second item for one task would carry a stale version.
      const twice = details.find((d, i) => details.findIndex((other) => other.task.id === d.task.id) !== i)
      if (twice) return yield* new Invalid({ field: "items", reason: `${twice.task.key} is in the batch twice; put its changes in one item` })
      const names = nameChecker()
      let projectKey: string | null = null
      const resolved = input.items.map((item, i) => {
        const detail = details[i]!
        const before = names.problems.length
        const label = (name: string) => names.found(findNamed("label", detail.labels, name))
        const plan = {
          priority: item.priority === undefined ? undefined : names.found(priorityOf(item.priority)),
          add: (item.addLabels ?? []).map(label),
          remove: (item.removeLabels ?? []).map(label),
          milestone: item.milestone === undefined ? undefined : names.found(milestoneNamed(detail.milestones, item.milestone, true)),
          status: item.column === undefined ? undefined : names.found(findNamed("status", liveStatuses(detail.statuses), item.column)),
        }
        if (projectKey === null && names.problems.length > before) projectKey = detail.project.key
        return plan
      })
      if (projectKey !== null) return yield* new NamesNotFound({ projectKey, problems: names.problems })
      const run = recorder(ids)
      /**
       * setLabels and setMilestone take no expected version: with `expect`, the task is read again just before each.
       * Versions this item's own ids wrote don't count, so a replay after a partial run finishes it.
       */
      const unchanged = (i: number, rpc: WriteRpc, task: Task, version: number) =>
        input.expect === undefined ? Effect.void : run.stopOn(i, rpc, Effect.flatMap(client["task.get"]({ key: task.key }), (now) => {
          const ours = new Set((["update", "labels", "milestone", "move"] as const).map((r) => ids(i, r)))
          const mine = new Set(now.history.flatMap((e) => {
            const { commandId, version: v } = e as { readonly commandId?: string; readonly version?: number }
            return commandId !== undefined && ours.has(commandId) && v !== undefined ? [v] : []
          }))
          const since = Array.from({ length: now.task.version - version }, (_, n) => version + n + 1)
          return now.task.version >= version && since.every((v) => mine.has(v)) ? Effect.void : Effect.fail(
            new VersionConflict({
              entity: "task",
              id: task.id,
              currentVersion: now.task.version,
              changedBy: now.actors.find((a) => a.id === now.task.updatedByActorId)?.name ?? "someone",
            }),
          )
        }))
      return yield* run.batch(input.items, (item, i) =>
        Effect.gen(function* () {
          const detail = details[i]!
          const { priority, add, remove, milestone, status } = resolved[i]!
          const { task } = detail
          let version = input.expect?.[task.key] ?? task.version
          const fields = {
            ...(item.title === undefined ? {} : { title: item.title }),
            ...(item.description === undefined ? {} : { description: item.description }),
            ...(priority === undefined ? {} : { priority }),
          }
          const update = Object.keys(fields).length
            ? yield* run.write(i, "update", (commandId) => client["task.update"]({ commandId, id: task.id, expectedVersion: version, ...fields }))
            : null
          if (update) version = update.result.version
          let labels: Written<Task> | null = null
          if (add.length || remove.length) {
            yield* unchanged(i, "labels", task, version)
            labels = yield* run.write(i, "labels", (commandId) =>
              client["task.setLabels"]({ commandId, id: task.id, add: add.map((l) => l.id), remove: remove.map((l) => l.id) }))
            version = labels.result.version
          }
          let moved: Written<Task> | null = null
          let inMilestone: Written<Task> | null = null
          if (milestone !== undefined) {
            yield* unchanged(i, "milestone", task, version)
            inMilestone = yield* run.write(i, "milestone", (commandId) =>
              client["task.setMilestone"]({ commandId, id: task.id, milestoneId: milestone?.id ?? null }))
            version = inMilestone.result.version
          }
          if (status !== undefined) {
            moved = yield* run.write(i, "move", (commandId) => client["task.move"]({ commandId, id: task.id, expectedVersion: version, statusId: status.id }))
          }
          return { detail, update, labels, milestone: inMilestone, moved } satisfies Changed
        }))
    })

    const comment = Effect.fn("TaskActions.comment")(function* (
      ids: CommandIds,
      input: { readonly key: string; readonly body: string; readonly files?: ReadonlyArray<EvidenceFile> },
    ) {
      const { task } = yield* client["task.get"]({ key: input.key })
      const run = recorder(ids)
      const outcome = yield* run.batch([input], (item, i) =>
        run.write(i, "comment", (commandId) =>
          client["comment.add"]({ commandId, taskId: task.id, body: item.body, ...(item.files?.length ? { files: item.files } : {}) })))
      return { ...outcome, result: outcome.result[0] ?? null }
    })

    const archive = Effect.fn("TaskActions.archive")(function* (ids: CommandIds, input: { readonly keys: ReadonlyArray<string> }) {
      const tasks = yield* Effect.forEach(input.keys, (key) => Effect.map(client["task.get"]({ key }), (d) => d.task))
      const run = recorder(ids)
      return yield* run.batch(tasks, (task, i) => run.write(i, "archive", (commandId) => client["task.archive"]({ commandId, id: task.id })))
    })

    return TaskActions.of({ list, get, create, change, comment, archive })
  }))
}
