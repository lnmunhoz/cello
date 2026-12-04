// Tasks by key and by name, for the CLI's task commands, Cello chat (CEL-153) and the MCP tools (CEL-239). Every name resolves first
// (reads only), so a name that matches nothing fails before anything is written. Each write RPC gets its own
// command id from `ids(item, rpc)`: the server keeps one receipt per id, so two RPCs sharing one would lose
// the second. A batch runs its items in order and stops at the first write that fails; the outcome says
// which ids were sent, which committed and what failed. Every task write passes the version it expects (the
// preview's, then what the write before it returned), so the board refuses a change someone else made between.
import { CelloClient, newCommandId } from "./client.ts"
import type { Comment, Label, Milestone, ProjectRef, Status, Task } from "@cello/contract/entities"
import { Invalid, type NotFound, type VersionConflict } from "@cello/contract/errors"
import type { EvidenceFile } from "@cello/contract/rpcs"
import type { TaskGraph } from "@cello/contract/links"
import type { ProjectContext, TaskDetail, TaskList } from "@cello/contract/views"
import { milestoneNamed } from "@cello/domain/milestone"
import { findNamed, type NameProblem, priorityOf, type PriorityLevel } from "@cello/domain/names"
import { liveStatuses } from "@cello/domain/status"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import type { RpcClientError } from "effect/rpc/RpcClientError"

export type WriteRpc = "create" | "update" | "labels" | "milestone" | "move" | "comment" | "archive" | "unarchive"

/** The command id for one RPC of one item. */
export type CommandIds = (item: number, rpc: WriteRpc) => string

export const commandIds = {
  /** `<base>:<item>:<rpc>`: chat's base is its tool call, so an SDK replay of that call writes nothing twice. */
  fromBase: (base: string): CommandIds => (item, rpc) => `${base}:${item}:${rpc}`,
  /** A new id for every RPC: the CLI's. */
  fresh: (() => newCommandId()) as CommandIds,
}

/** A name that matched nothing, with the project it was looked up in. */
export type ProjectNameProblem = NameProblem & { readonly projectKey: string }

/** Names that matched nothing, found before anything was written; each caller words them. */
export class NamesNotFound extends Data.TaggedError("NamesNotFound")<{
  readonly problems: ReadonlyArray<ProjectNameProblem>
}> {}

/** A write whose answer didn't come in time: it may or may not have committed. */
export class OutcomeUnknown extends Data.TaggedError("OutcomeUnknown") {}

/** A read before the writes, with limits, got no answer in time (or the call's time ran out): nothing was written. */
export class BoardTimeout extends Data.TaggedError("BoardTimeout") {}

/** The board's refusals before anything is written, names that matched nothing, a read too slow and a lost connection. */
export type ReadError = NotFound | Invalid | NamesNotFound | BoardTimeout | RpcClientError
type WriteError = NotFound | Invalid | VersionConflict

const isWriteError = <E>(error: E): error is Extract<E, WriteError> =>
  Predicate.isTagged(error, "NotFound") || Predicate.isTagged(error, "Invalid") || Predicate.isTagged(error, "VersionConflict")

/** The write that stopped a batch: its item, its RPC and why. */
export interface Failure {
  readonly item: number
  readonly rpc: WriteRpc
  readonly error: WriteError | OutcomeUnknown
}

/**
 * `result` holds the items done before `failed`; the ones after it never ran. A stop (the signal, or no time left
 * to start an RPC) leaves `failed` null: the item it reached may have committed some of its RPCs.
 */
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

/** A task key (any case) and the version a preview showed: a change made since is refused. */
export type Versions = Readonly<Record<string, number>>

/**
 * Limits for a caller that can't wait forever (chat): each RPC's answer, and the whole call, after which no new
 * RPC starts; and a signal that stops the batch once the current RPC is done. The CLI passes none.
 */
export interface Limits {
  readonly rpc: Duration.Input
  readonly total: Duration.Input
  readonly signal?: AbortSignal
}

/**
 * The limits chat and the MCP tools pass: an answer to each RPC within 10 s, no new RPC after 90 s (under the SDK's
 * 120 s per call). A lost answer then becomes OutcomeUnknown, so a batch reports what it did before it.
 */
export const limitsFor = (signal: AbortSignal | undefined): Limits => ({ rpc: "10 seconds", total: "90 seconds", ...(signal ? { signal } : {}) })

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
  readonly dueDate?: string
}

export interface ChangeItem {
  readonly key: string
  readonly title?: string
  readonly description?: string
  readonly priority?: string
  readonly dueDate?: string | null
  /** A task key; null takes it out of its parent. */
  readonly parent?: string | null
  readonly addLabels?: ReadonlyArray<string>
  readonly removeLabels?: ReadonlyArray<string>
  /** `none` takes it out of its milestone. */
  readonly milestone?: string
  readonly column?: string
  /** Task keys: place it just above (`before`) or below (`after`) that task. */
  readonly before?: string
  readonly after?: string
}

/** A create with every name resolved: what will be written. */
export interface CreatePlan {
  readonly context: ProjectContext
  readonly items: ReadonlyArray<{
    readonly item: CreateItem
    readonly status: Status | undefined
    readonly labels: ReadonlyArray<Label>
    readonly milestone: Milestone | null | undefined
    readonly priority: PriorityLevel | undefined
    readonly parent: Task | undefined
  }>
}

/** A change with every task read and every name resolved: what will be written, and the task as it is. */
export interface ChangePlan {
  readonly items: ReadonlyArray<{
    readonly item: ChangeItem
    readonly detail: TaskDetail
    readonly priority: PriorityLevel | undefined
    readonly add: ReadonlyArray<Label>
    readonly remove: ReadonlyArray<Label>
    readonly milestone: Milestone | null | undefined
    readonly status: Status | undefined
    readonly parent: Task | null | undefined
    readonly before: Task | undefined
    readonly after: Task | undefined
  }>
}

/** One item of `change`: the task as read before, and each write, null when not sent. */
export interface Changed {
  readonly detail: TaskDetail
  readonly update: Written<Task> | null
  readonly labels: Written<Task> | null
  readonly milestone: Written<Task> | null
  readonly moved: Written<Task> | null
}

class Stopped extends Data.TaggedError("Stopped")<{ readonly failure: Failure | null }> {}

/** Collects names that match nothing, so all of them are reported at once. */
const nameChecker = () => {
  const problems: ProjectNameProblem[] = []
  const found = <T>(projectKey: string, match: { readonly found: T } | { readonly problem: NameProblem }): T => {
    if ("found" in match) return match.found
    problems.push({ ...match.problem, projectKey })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a placeholder never read: every caller returns NamesNotFound once `problems` has one
    return undefined as T
  }
  return { problems, found }
}

/** The version a preview showed for `key`, in any case. */
const expectedOf = (expect: Versions | undefined, key: string) =>
  expect === undefined ? undefined : Object.entries(expect).find(([k]) => k.toUpperCase() === key.toUpperCase())?.[1]

/**
 * The ids a call sends and commits. `read` runs a read before the writes, and `write` sends one RPC under its id;
 * a board refusal, a deadline or a stop becomes Stopped. With limits, each RPC (read or write) gets `rpc` to answer,
 * none starts after `total`, and no write starts once `signal` aborted. A write whose answer is lost (no answer in
 * time, the connection gone) has an unknown outcome, so the items committed before it stay reported.
 */
const recorder = (ids: CommandIds, limits: Limits | undefined) =>
  Effect.map(Clock.currentTimeMillis, (start) => {
    const used: string[] = []
    const committed: string[] = []
    const ends = limits === undefined ? Infinity : start + Duration.toMillis(limits.total)
    const timeLeft = Effect.map(Clock.currentTimeMillis, (now) => now < ends)
    const read = <A, E, R>(call: Effect.Effect<A, E, R>): Effect.Effect<A, E | BoardTimeout, R> =>
      limits === undefined
        ? call
        : Effect.gen(function* () {
          if (!(yield* timeLeft)) return yield* new BoardTimeout()
          return yield* Effect.timeoutOrElse(call, { duration: limits.rpc, orElse: () => Effect.fail(new BoardTimeout()) })
        })
    const write = <A, E, R>(item: number, rpc: WriteRpc, call: (commandId: string) => Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        if (limits?.signal?.aborted || !(yield* timeLeft)) return yield* new Stopped({ failure: null })
        const commandId = ids(item, rpc)
        used.push(commandId)
        const unknown = () => new Stopped({ failure: { item, rpc, error: new OutcomeUnknown() } })
        const sent = limits === undefined
          ? call(commandId)
          : Effect.catchIf(
            Effect.timeoutOrElse(call(commandId), { duration: limits.rpc, orElse: () => Effect.fail(unknown()) }),
            (error) => Predicate.isTagged(error, "RpcClientError"),
            () => Effect.fail(unknown()),
          )
        const result = yield* Effect.catchIf(sent, isWriteError, (error) => Effect.fail(new Stopped({ failure: { item, rpc, error } })))
        committed.push(commandId)
        return result
      })
    /** Runs `one` for each item in order, until one stops. */
    const batch = <I, A, E, R>(items: ReadonlyArray<I>, one: (item: I, index: number) => Effect.Effect<A, E | Stopped, R>) =>
      Effect.gen(function* () {
        const done: A[] = []
        for (const [index, item] of items.entries()) {
          const step = yield* one(item, index).pipe(
            Effect.map((value) => ({ value })),
            Effect.catchIf((error): error is Stopped => Predicate.isTagged(error, "Stopped"), (stopped) => Effect.succeed({ failure: stopped.failure })),
          )
          if ("failure" in step) return { result: done, used, committed, failed: step.failure } satisfies Outcome<A[]>
          done.push(step.value)
        }
        return { result: done, used, committed, failed: null } satisfies Outcome<A[]>
      })
    return { read, write, batch }
  })

type Read = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.Effect<A, E | BoardTimeout, R>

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
  /** The reads and name lookups of `create`, writing nothing: chat's preview. */
  readonly prepareCreate: (input: { readonly project: ProjectRef; readonly items: ReadonlyArray<CreateItem> }, limits?: Limits) => Effect.Effect<CreatePlan, ReadError>
  readonly create: (
    ids: CommandIds,
    input: { readonly project: ProjectRef; readonly items: ReadonlyArray<CreateItem>; readonly limits?: Limits },
  ) => Effect.Effect<Outcome<ReadonlyArray<Written<Task>>> & { readonly context: ProjectContext }, ReadError>
  /** The reads and name lookups of `change`, writing nothing: chat's preview. */
  readonly prepareChange: (items: ReadonlyArray<ChangeItem>, limits?: Limits) => Effect.Effect<ChangePlan, ReadError>
  readonly change: (
    ids: CommandIds,
    input: { readonly items: ReadonlyArray<ChangeItem>; readonly expect?: Versions; readonly limits?: Limits },
  ) => Effect.Effect<Outcome<ReadonlyArray<Changed>>, ReadError>
  readonly comment: (
    ids: CommandIds,
    input: { readonly key: string; readonly body: string; readonly files?: ReadonlyArray<EvidenceFile>; readonly limits?: Limits },
  ) => Effect.Effect<Outcome<Written<Comment> | null> & { readonly task: Task }, ReadError>
  /** The tasks `archive` would archive, writing nothing: chat's preview. A key twice in the batch is refused. */
  readonly prepareArchive: (keys: ReadonlyArray<string>, limits?: Limits) => Effect.Effect<ReadonlyArray<Task>, ReadError>
  readonly archive: (
    ids: CommandIds,
    input: { readonly keys: ReadonlyArray<string>; readonly limits?: Limits },
  ) => Effect.Effect<Outcome<ReadonlyArray<Written<Task>>>, ReadError>
  /** Brings archived tasks back where they were; as `archive`, a key twice is refused. */
  readonly unarchive: (
    ids: CommandIds,
    input: { readonly keys: ReadonlyArray<string>; readonly limits?: Limits },
  ) => Effect.Effect<Outcome<ReadonlyArray<Written<Task>>>, ReadError>
}>()("cello/TaskActions") {
  static readonly layer: Layer.Layer<TaskActions, never, CelloClient> = Layer.effect(TaskActions, Effect.gen(function* () {
    const client = yield* CelloClient
    const taskOf = (read: Read, key: string) => Effect.map(read(client["task.get"]({ key })), (d) => d.task)

    const list = Effect.fn("TaskActions.list")(function* (input: Parameters<TaskActions["Service"]["list"]>[0]) {
      const found = yield* client["task.list"]({
        project: input.project,
        ...(input.column === undefined ? {} : { status: input.column }),
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.milestone === undefined ? {} : { milestone: input.milestone }),
      })
      const priority = input.priority === undefined ? undefined : priorityOf(input.priority)
      if (priority !== undefined && "problem" in priority) return yield* new NamesNotFound({ problems: [{ ...priority.problem, projectKey: found.project.key }] })
      const tasks = priority === undefined ? found.tasks : found.tasks.filter((t) => t.priority === priority.found)
      const limit = input.limit ?? tasks.length
      return { list: found, tasks: tasks.slice(0, limit), total: tasks.length, truncated: tasks.length > limit }
    })

    const get = Effect.fn("TaskActions.get")(function* (key: string, options?: { readonly related?: boolean }) {
      const detail = yield* client["task.get"]({ key })
      const related = options?.related ? yield* client["task.related"]({ key, depth: 1 }) : null
      return { detail, related }
    })

    const planCreate = (read: Read, input: { readonly project: ProjectRef; readonly items: ReadonlyArray<CreateItem> }) => Effect.gen(function* () {
      const context = yield* read(client["context"]({ project: input.project }))
      const key = context.project.key
      const names = nameChecker()
      const resolved = input.items.map((item) => ({
        item,
        status: item.column === undefined ? undefined : names.found(key, findNamed("status", liveStatuses(context.statuses), item.column)),
        labels: (item.labels ?? []).map((name) => names.found(key, findNamed("label", context.labels, name))),
        milestone: item.milestone === undefined ? undefined : names.found(key, milestoneNamed(context.milestones, item.milestone, true)),
        priority: item.priority === undefined ? undefined : names.found(key, priorityOf(item.priority)),
      }))
      if (names.problems.length) return yield* new NamesNotFound({ problems: names.problems })
      const parents = yield* Effect.forEach(input.items, (item) => item.parent === undefined ? Effect.succeed(undefined) : taskOf(read, item.parent))
      return { context, items: resolved.map((r, i) => ({ ...r, parent: parents[i] })) } satisfies CreatePlan
    })

    const prepareCreate = Effect.fn("TaskActions.prepareCreate")(function* (input: { readonly project: ProjectRef; readonly items: ReadonlyArray<CreateItem> }, limits?: Limits) {
      return yield* planCreate((yield* recorder(commandIds.fresh, limits)).read, input)
    })

    const create = Effect.fn("TaskActions.create")(function* (
      ids: CommandIds,
      input: { readonly project: ProjectRef; readonly items: ReadonlyArray<CreateItem>; readonly limits?: Limits },
    ) {
      const run = yield* recorder(ids, input.limits)
      const { context, items } = yield* planCreate(run.read, input)
      const outcome = yield* run.batch(items, ({ item, status, labels, milestone, priority, parent }, i) =>
        run.write(i, "create", (commandId) =>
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
            ...(item.dueDate === undefined ? {} : { dueDate: item.dueDate }),
          })))
      return { ...outcome, context }
    })

    const planChange = (read: Read, items: ReadonlyArray<ChangeItem>) => Effect.gen(function* () {
      const details = yield* Effect.forEach(items, (item) => read(client["task.get"]({ key: item.key })))
      // Every task is read before the first write, so a second item for one task would carry a stale version.
      const twice = details.find((d, i) => details.findIndex((other) => other.task.id === d.task.id) !== i)
      if (twice) return yield* new Invalid({ field: "items", reason: `${twice.task.key} is in the batch twice; put its changes in one item` })
      const names = nameChecker()
      const resolved = items.map((item, i) => {
        const detail = details[i]!
        const key = detail.project.key
        const label = (name: string) => names.found(key, findNamed("label", detail.labels, name))
        return {
          item,
          detail,
          priority: item.priority === undefined ? undefined : names.found(key, priorityOf(item.priority)),
          add: (item.addLabels ?? []).map(label),
          remove: (item.removeLabels ?? []).map(label),
          milestone: item.milestone === undefined ? undefined : names.found(key, milestoneNamed(detail.milestones, item.milestone, true)),
          status: item.column === undefined ? undefined : names.found(key, findNamed("status", liveStatuses(detail.statuses), item.column)),
        }
      })
      if (names.problems.length) return yield* new NamesNotFound({ problems: names.problems })
      const keyed = (key: string | null | undefined) => key === undefined || key === null ? Effect.succeed(key) : taskOf(read, key)
      return {
        items: yield* Effect.forEach(resolved, (r) =>
          Effect.gen(function* () {
            return { ...r, parent: yield* keyed(r.item.parent), before: (yield* keyed(r.item.before)) ?? undefined, after: (yield* keyed(r.item.after)) ?? undefined }
          })),
      } satisfies ChangePlan
    })

    const prepareChange = Effect.fn("TaskActions.prepareChange")(function* (items: ReadonlyArray<ChangeItem>, limits?: Limits) {
      return yield* planChange((yield* recorder(commandIds.fresh, limits)).read, items)
    })

    const change = Effect.fn("TaskActions.change")(function* (
      ids: CommandIds,
      input: { readonly items: ReadonlyArray<ChangeItem>; readonly expect?: Versions; readonly limits?: Limits },
    ) {
      const run = yield* recorder(ids, input.limits)
      const { items } = yield* planChange(run.read, input.items)
      return yield* run.batch(items, (plan, i) =>
        Effect.gen(function* () {
          const { item, detail, priority, add, remove, milestone, status, parent, before, after } = plan
          const { task } = detail
          // Each write passes the version the one before it returned, so the board refuses a change from anyone else.
          let version = expectedOf(input.expect, task.key) ?? task.version
          const fields = {
            ...(item.title === undefined ? {} : { title: item.title }),
            ...(item.description === undefined ? {} : { description: item.description }),
            ...(priority === undefined ? {} : { priority }),
            ...(item.dueDate === undefined ? {} : { dueDate: item.dueDate }),
            ...(parent === undefined ? {} : { parentId: parent?.id ?? null }),
          }
          const update = Object.keys(fields).length
            ? yield* run.write(i, "update", (commandId) => client["task.update"]({ commandId, id: task.id, expectedVersion: version, ...fields }))
            : null
          if (update) version = update.result.version
          const labels = add.length || remove.length
            ? yield* run.write(i, "labels", (commandId) =>
              client["task.setLabels"]({ commandId, id: task.id, expectedVersion: version, add: add.map((l) => l.id), remove: remove.map((l) => l.id) }))
            : null
          if (labels) version = labels.result.version
          const inMilestone = milestone !== undefined
            ? yield* run.write(i, "milestone", (commandId) =>
              client["task.setMilestone"]({ commandId, id: task.id, expectedVersion: version, milestoneId: milestone?.id ?? null }))
            : null
          if (inMilestone) version = inMilestone.result.version
          const moved = status !== undefined || before !== undefined || after !== undefined
            ? yield* run.write(i, "move", (commandId) =>
              client["task.move"]({
                commandId,
                id: task.id,
                expectedVersion: version,
                statusId: status?.id ?? task.statusId,
                // The board's neighbors: `before` sorts above the task, so "before CEL-3" is CEL-3 below it.
                ...(before ? { after: before.id } : {}),
                ...(after ? { before: after.id } : {}),
              }))
            : null
          return { detail, update, labels, milestone: inMilestone, moved } satisfies Changed
        }))
    })

    const comment = Effect.fn("TaskActions.comment")(function* (
      ids: CommandIds,
      input: { readonly key: string; readonly body: string; readonly files?: ReadonlyArray<EvidenceFile>; readonly limits?: Limits },
    ) {
      const run = yield* recorder(ids, input.limits)
      const task = yield* taskOf(run.read, input.key)
      const outcome = yield* run.batch([input], (item, i) =>
        run.write(i, "comment", (commandId) =>
          client["comment.add"]({ commandId, taskId: task.id, body: item.body, ...(item.files?.length ? { files: item.files } : {}) })))
      return { ...outcome, result: outcome.result[0] ?? null, task }
    })

    const planArchive = (read: Read, keys: ReadonlyArray<string>) => Effect.gen(function* () {
      const twice = keys.find((key, i) => keys.findIndex((other) => other.toUpperCase() === key.toUpperCase()) !== i)
      if (twice !== undefined) return yield* new Invalid({ field: "keys", reason: `${twice.toUpperCase()} is in the batch twice` })
      return yield* Effect.forEach(keys, (key) => taskOf(read, key))
    })

    const prepareArchive = Effect.fn("TaskActions.prepareArchive")(function* (keys: ReadonlyArray<string>, limits?: Limits) {
      return yield* planArchive((yield* recorder(commandIds.fresh, limits)).read, keys)
    })

    const archiving = (rpc: "archive" | "unarchive") =>
      Effect.fn(`TaskActions.${rpc}`)(function* (ids: CommandIds, input: { readonly keys: ReadonlyArray<string>; readonly limits?: Limits }) {
        const run = yield* recorder(ids, input.limits)
        const tasks = yield* planArchive(run.read, input.keys)
        return yield* run.batch(tasks, (task, i) =>
          run.write(i, rpc, (commandId) => client[rpc === "archive" ? "task.archive" : "task.unarchive"]({ commandId, id: task.id })))
      })

    return TaskActions.of({ list, get, prepareCreate, create, prepareChange, change, comment, prepareArchive, archive: archiving("archive"), unarchive: archiving("unarchive") })
  }))
}
