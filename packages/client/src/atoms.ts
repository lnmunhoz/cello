// The thin atom layer over the pure sync and command code: one synced atom fed by `follow`,
// a list of optimistic patches, the view the screens read, and command atoms for writes.
import type { KnownStatusCategory, LabelGroup, Priority, Scope } from "@cello/contract/entities"
import type { CelloEvent } from "@cello/contract/events"
import type { SearchResults } from "@cello/contract/search"
import type { TaskTimeline } from "@cello/contract/views"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Atom from "effect/reactivity/Atom"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"
import { actorIdsOf, feedOf, withLive } from "./activity.ts"
import { CelloClient, newCommandId } from "./client.ts"
import { type CommandError, describeError, describeFailure } from "./commands/describeError.ts"
import { begin, confirm, pendingOf, prune, rollback, view, type Patch, type Pending } from "./commands/optimistic.ts"
import * as patches from "./commands/patches.ts"
import { applyCommentEvents } from "./sync/comments.ts"
import { documentBySlug } from "./sync/documents.ts"
import { projectByKey } from "./sync/selectors.ts"
import { follow, followsWorkspace, sourceFromClient, type Synced } from "./sync/follow.ts"
import type { BoardState } from "./sync/applyEvents.ts"

type Client = CelloClient["Service"]

export interface CommandSpec<Args, A, E extends CommandError> {
  /** The change to show at once, or null for none. `commandId` doubles as a temporary row id. */
  readonly patch?: (args: Args, ctx: { readonly state: BoardState; readonly commandId: string }) => Patch | null
  readonly call: (client: Client, args: Args, commandId: string) => Effect.Effect<{ readonly result: A; readonly seq: number | null }, E>
  /** What the error toast names, like a task key. */
  readonly subject?: (args: Args, state: BoardState) => string | undefined
  /** Runs after the RPC succeeds, with the registry. */
  readonly onSuccess?: (registry: AtomRegistry.AtomRegistry) => void
  /** Errors every screen that runs it shows itself, so no toast. A screen that shows them all runs `.inline`. */
  readonly quiet?: (error: E) => boolean
}

/** Who tells the human a command failed: the toast, or the screen that ran it (it shows the error itself). */
export type Report = "toast" | "inline"

/** Which activity to show: a project by key, and optionally only one source's changes. */
export interface ActivityQuery {
  readonly project: string
  /**
   * `YOU` or an agent's name (@cello/client/activity's `actorIdsOf`); none for everyone's. A name, not
   * actor ids, keys the atoms, so a new actor with that name joins the feed instead of starting it over.
   */
  readonly source?: string
}

/** A refusal about a column's name, which the screen shows next to the field. */
const isInvalidName = (error: CommandError): boolean => error._tag === "Invalid" && error.field === "name"

/** The JSON key of `searchFamily`. */
const decodeSearchKey = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ query: Schema.String, workspaceId: Schema.NullOr(Schema.String), limit: Schema.Finite })),
)

export interface CelloAtomsOptions {
  /** Shown when a command fails, after its patch is rolled back. */
  readonly onError?: (message: string, error: unknown) => void
  readonly retryDelay?: number
}

export const makeCelloAtoms = (runtime: Atom.AtomRuntime<CelloClient>, options: CelloAtomsOptions = {}) => {
  /** The workspace to follow; null follows the server's default. */
  const workspaceIdAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)

  const syncedAtom = runtime
    .atom((get) => {
      const workspaceId = get(workspaceIdAtom)
      const scope: Scope | undefined = workspaceId === null ? undefined : { workspaceId }
      return Stream.unwrap(
        Effect.gen(function* () {
          const client = yield* CelloClient
          return follow(sourceFromClient(client), { ...(scope ? { scope } : {}), retryDelay: options.retryDelay ?? 1000 })
        }),
      )
    })
    .pipe(Atom.keepAlive)

  const pendingAtom = Atom.make<ReadonlyArray<Pending>>([]).pipe(Atom.keepAlive)

  /**
   * The synced state of the workspace asked for. While a switch loads, the synced atom still holds
   * the old workspace's state; this waits instead, so no screen acts on the old workspace's rows.
   */
  const currentAtom = Atom.make((get): AsyncResult.AsyncResult<Synced, unknown> => {
    const synced = get(syncedAtom)
    const wanted = get(workspaceIdAtom)
    if (AsyncResult.isSuccess(synced) && !followsWorkspace(synced.value, wanted)) return AsyncResult.initial(true)
    return synced
  })

  /** What the screens show: synced state plus the live optimistic patches. */
  const boardAtom = Atom.make((get) => AsyncResult.map(get(currentAtom), (synced) => view(synced, get(pendingAtom))))

  /** The connection's state as one value, so what depends on it reruns only when it changes. */
  const connectionAtom = Atom.make((get) => {
    const synced = get(syncedAtom)
    return AsyncResult.isSuccess(synced) ? synced.value.connection : null
  })

  /** How many events the stream skipped because this build can't read them (CEL-131). */
  const unreadableAtom = Atom.make((get) => {
    const synced = get(syncedAtom)
    return AsyncResult.isSuccess(synced) ? synced.value.unreadable : 0
  })

  /**
   * The server's build (CEL-37), asked for each time the connection goes live: a server restarted on a
   * new build is noticed as soon as the tab reconnects to it. Asked again each time the stream skips an
   * event this build can't read (CEL-131): the server runs a newer build, and the reload bar should
   * hear of it. While reconnecting it waits, keeping the last answer.
   */
  const serverBuildAtom = runtime
    .atom((get) => {
      get(unreadableAtom)
      const live = get(connectionAtom) === "live"
      return Effect.gen(function* () {
        if (!live) return yield* Effect.never
        return yield* (yield* CelloClient)["server.build"]({})
      })
    })
    .pipe(Atom.keepAlive)

  /**
   * The newest `limit` builds the server has run (CEL-50), asked for once the server's build is known
   * and again whenever it changes: a server records a new build when it starts on it.
   */
  const buildsFamily = Atom.family((limit: number) =>
    runtime.atom((get) =>
      Effect.gen(function* () {
        yield* get.result(serverBuildAtom)
        return yield* (yield* CelloClient)["builds.list"]({ limit })
      })))

  const current = (registry: AtomRegistry.AtomRegistry) => {
    const synced = registry.get(syncedAtom)
    return AsyncResult.isSuccess(synced) ? synced.value : null
  }

  const commandAtom = <Args, A, E extends CommandError>(spec: CommandSpec<Args, A, E>, report: Report) =>
    runtime.fn(
      (args: Args, get) =>
        Effect.gen(function* () {
          const client = yield* CelloClient
          const registry = get.registry
          const commandId = newCommandId()
          const synced = current(registry)
          const shown = synced ? view(synced, registry.get(pendingAtom)) : null
          const patch = synced && shown ? (spec.patch?.(args, { state: shown, commandId }) ?? null) : null
          if (synced && patch) {
            registry.set(pendingAtom, begin(prune(registry.get(pendingAtom), synced), pendingOf(commandId, synced.epoch, patch)))
          }
          const exit = yield* Effect.exit(spec.call(client, args, commandId))
          if (Exit.isSuccess(exit)) {
            registry.set(pendingAtom, confirm(registry.get(pendingAtom), commandId, exit.value.seq))
            spec.onSuccess?.(registry)
            return exit.value.result
          }
          registry.set(pendingAtom, rollback(registry.get(pendingAtom), commandId))
          const error = Cause.findErrorOption(exit.cause)
          const quiet = Option.isSome(error) && spec.quiet?.(error.value) === true
          if (report === "toast" && !quiet && !Cause.hasInterruptsOnly(exit.cause)) {
            const subject = shown ? spec.subject?.(args, shown) : undefined
            const message = Option.isSome(error) ? describeError(error.value, { subject }) : describeFailure(Cause.squash(exit.cause))
            options.onError?.(message, Cause.squash(exit.cause))
          }
          return yield* Effect.failCause(exit.cause)
        }),
      { concurrent: true },
    )

  /** A command's atom, which toasts its failure; its `.inline` twin leaves the failure to the screen that ran it. */
  const command = <Args, A, E extends CommandError>(spec: CommandSpec<Args, A, E>) =>
    Object.assign(commandAtom(spec, "toast"), { inline: commandAtom(spec, "inline") })

  const taskKey = (args: { readonly id: string }, state: BoardState) => state.tasks[args.id]?.key

  const commands = {
    createWorkspace: command({
      call: (c, a: { name: string }, commandId) => c["workspace.create"]({ commandId, ...a }),
      // workspace.created goes to the new workspace's scope, so take a fresh snapshot to list it.
      onSuccess: (registry) => registry.refresh(syncedAtom),
    }),
    createProject: command({
      call: (c, a: { workspaceId: string; name: string; key: string; color?: string; repoPath?: string }, commandId) =>
        c["project.create"]({ commandId, ...a }),
      quiet: (e) => e._tag === "KeyTaken",
    }),
    updateProject: command({
      patch: (a: { id: string; name?: string; color?: string; description?: string }) => patches.updateProject(a.id, a),
      call: (c, a, commandId) => c["project.update"]({ commandId, ...a }),
    }),
    createTask: command({
      patch: (
        // `milestoneId` (CEL-132): made already in that open milestone (a milestone's Add a task, a swimlane's +).
        a: { projectId: string; title: string; statusId: string; position: string; before: string | null; after: string | null; milestoneId?: string | null },
        { state, commandId },
      ) => {
        const project = state.projects[a.projectId]
        if (!project) return null
        const now = Date.now()
        return patches.addTask({
          id: `optimistic:${commandId}`,
          projectId: a.projectId,
          number: 0,
          key: `${project.key}-…`,
          title: a.title,
          description: "",
          statusId: a.statusId,
          priority: 0,
          position: a.position,
          dueDate: null,
          parentId: null,
          labelIds: [],
          milestoneId: a.milestoneId ?? null,
          createdByActorId: "",
          updatedByActorId: null,
          commentCount: 0,
          lastCommentAt: null,
          version: 0,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
        })
      },
      call: (c, a, commandId) =>
        c["task.create"]({
          commandId,
          projectId: a.projectId,
          title: a.title,
          statusId: a.statusId,
          before: a.before,
          after: a.after,
          ...(a.milestoneId ? { milestoneId: a.milestoneId } : {}),
        }),
    }),
    moveTask: command({
      patch: (a: { id: string; expectedVersion?: number; statusId: string; position: string; before: string | null; after: string | null }) =>
        patches.moveTask(a.id, a.statusId, a.position),
      call: (c, a, commandId) =>
        c["task.move"]({
          commandId,
          id: a.id,
          statusId: a.statusId,
          before: a.before,
          after: a.after,
          ...(a.expectedVersion === undefined ? {} : { expectedVersion: a.expectedVersion }),
        }),
      subject: taskKey,
    }),
    updateTask: command({
      patch: (a: {
        id: string
        expectedVersion: number
        title?: string
        description?: string
        priority?: Priority
        dueDate?: string | null
        parentId?: string | null
      }) => {
        const { id, expectedVersion: _, ...fields } = a
        return patches.updateTask(id, fields)
      },
      call: (c, a, commandId) => c["task.update"]({ commandId, ...a }),
      subject: taskKey,
    }),
    setTaskLabels: command({
      patch: (a: { id: string; add: ReadonlyArray<string>; remove: ReadonlyArray<string> }) => patches.setTaskLabels(a.id, a.add, a.remove),
      call: (c, a, commandId) => c["task.setLabels"]({ commandId, ...a }),
      subject: taskKey,
    }),
    // A task's milestone (CEL-113): at most one; null takes it out.
    setTaskMilestone: command({
      patch: (a: { id: string; milestoneId: string | null }) => patches.setTaskMilestone(a.id, a.milestoneId),
      call: (c, a, commandId) => c["task.setMilestone"]({ commandId, ...a }),
      subject: taskKey,
    }),
    // A new milestone, last in its project (CEL-113); with `taskId`, that task goes in it right after
    // (the task panel's "New milestone…"), shown at once.
    createMilestone: command({
      patch: (a: { projectId: string; name: string; goal?: string; targetDate?: string | null; taskId?: string }, { state, commandId }) => {
        const id = `optimistic:${commandId}`
        const last = Object.values(state.milestones).filter((m) => m.projectId === a.projectId).reduce((max, m) => (m.position > max ? m.position : max), "")
        const now = Date.now()
        const add = patches.addMilestone({
          id,
          projectId: a.projectId,
          name: a.name.trim(),
          goal: a.goal?.trim() ?? "",
          targetDate: a.targetDate ?? null,
          // Sorts after every position the project has.
          position: `${last}~`,
          state: "open",
          closedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        return a.taskId === undefined ? add : (s) => patches.setTaskMilestone(a.taskId!, id)(add(s))
      },
      call: (c, a, commandId) =>
        Effect.gen(function* () {
          const { taskId, ...fields } = a
          const created = yield* c["milestone.create"]({ commandId, ...fields })
          if (taskId === undefined) return created
          const assigned = yield* c["task.setMilestone"]({ commandId: `${commandId}:assign`, id: taskId, milestoneId: created.result.id })
          return { result: created.result, seq: assigned.seq ?? created.seq }
        }),
    }),
    // A milestone's name, goal or date, or a move in the order between two neighbors (CEL-132): `position`
    // is shown meanwhile, `before`/`after` are what the server places it by.
    updateMilestone: command({
      patch: (a: { id: string; name?: string; goal?: string; targetDate?: string | null; position?: string; before?: string | null; after?: string | null }) =>
        patches.updateMilestone(a.id, {
          ...(a.name === undefined ? {} : { name: a.name.trim() }),
          ...(a.goal === undefined ? {} : { goal: a.goal.trim() }),
          ...(a.targetDate === undefined ? {} : { targetDate: a.targetDate }),
          ...(a.position === undefined ? {} : { position: a.position }),
        }),
      call: (c, a, commandId) => {
        const { position: _, ...rest } = a
        return c["milestone.update"]({ commandId, ...rest })
      },
    }),
    // Closing and reopening are the board's (CEL-132); the server refuses the CLI.
    closeMilestone: command({
      patch: (a: { id: string }) => patches.setMilestoneState(a.id, "closed"),
      call: (c, a, commandId) => c["milestone.close"]({ commandId, id: a.id }),
    }),
    reopenMilestone: command({
      patch: (a: { id: string }) => patches.setMilestoneState(a.id, "open"),
      call: (c, a, commandId) => c["milestone.reopen"]({ commandId, id: a.id }),
    }),
    archiveTask: command({
      patch: (a: { id: string }) => patches.archiveTask(a.id),
      call: (c, a, commandId) => c["task.archive"]({ commandId, ...a }),
      subject: taskKey,
    }),
    // Columns (CEL-234). `position` is shown meanwhile; `before`/`after` are what the server places by
    // (selectors' `placement`/`placementAtEnd`). Name errors show inline under the field, not as a toast.
    createStatus: command({
      patch: (
        a: { workspaceId: string; name: string; color: string; category?: KnownStatusCategory; hidden?: boolean; position: string; before?: string | null; after?: string | null },
        { commandId },
      ) => {
        const now = Date.now()
        return patches.addStatus({
          id: `optimistic:${commandId}`,
          workspaceId: a.workspaceId,
          name: a.name.trim(),
          color: a.color,
          category: a.category ?? "started",
          hidden: a.hidden ?? false,
          position: a.position,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        })
      },
      call: (c, a, commandId) => {
        const { position: _, ...rest } = a
        return c["status.create"]({ commandId, ...rest })
      },
      quiet: isInvalidName,
    }),
    updateStatus: command({
      patch: (a: {
        id: string
        name?: string
        color?: string
        category?: KnownStatusCategory
        hidden?: boolean
        position?: string
        before?: string | null
        after?: string | null
      }) =>
        patches.updateStatus(a.id, {
          ...(a.name === undefined ? {} : { name: a.name }),
          ...(a.color === undefined ? {} : { color: a.color }),
          ...(a.category === undefined ? {} : { category: a.category }),
          ...(a.hidden === undefined ? {} : { hidden: a.hidden }),
          ...(a.position === undefined ? {} : { position: a.position }),
        }),
      call: (c, a, commandId) => {
        const { position: _, ...rest } = a
        return c["status.update"]({ commandId, ...rest })
      },
      quiet: isInvalidName,
    }),
    // No optimistic patch: its tasks' moves and the delete arrive as events, all from one command.
    // Invalid refusals show inline in the delete dialog; NotFound still toasts.
    deleteStatus: command({
      call: (c, a: { id: string; moveTo?: string }, commandId) => c["status.delete"]({ commandId, ...a }),
      quiet: (e) => e._tag === "Invalid",
    }),
    createLabel: command({
      patch: (a: { projectId: string; name: string; color: string; group?: LabelGroup }, { commandId }) => {
        const now = Date.now()
        return patches.addLabel({ id: `optimistic:${commandId}`, ...a, group: a.group ?? "none", createdAt: now, updatedAt: now, archivedAt: null })
      },
      call: (c, a, commandId) => c["label.create"]({ commandId, ...a }),
    }),
    updateLabel: command({
      patch: (a: { id: string; name?: string; color?: string; group?: LabelGroup }) => patches.updateLabel(a.id, a),
      call: (c, a, commandId) => c["label.update"]({ commandId, ...a }),
    }),
    archiveLabel: command({
      patch: (a: { id: string }) => patches.archiveLabel(a.id),
      call: (c, a, commandId) => c["label.archive"]({ commandId, ...a }),
    }),
    addComment: command({
      call: (c, a: { taskId: string; body: string; attachmentIds?: ReadonlyArray<string> }, commandId) => c["comment.add"]({ commandId, ...a }),
    }),
    editComment: command({
      call: (c, a: { id: string; body: string }, commandId) => c["comment.edit"]({ commandId, ...a }),
    }),
    deleteComment: command({
      call: (c, a: { id: string }, commandId) => c["comment.delete"]({ commandId, ...a }),
    }),
    // An emoji reaction on a comment (CEL-77); the chip follows when the event arrives.
    reactToComment: command({
      call: (c, a: { commentId: string; emoji: string; on: boolean }, commandId) => c["comment.react"]({ commandId, ...a }),
    }),
  }

  /** Goes up each time a fresh snapshot replaces the synced state; 0 before the first. */
  const epochAtom = Atom.make((get) => {
    const synced = get(syncedAtom)
    return AsyncResult.isSuccess(synced) ? synced.value.epoch : 0
  })

  /**
   * A value loaded once with `load`, then kept current by `apply` over each batch of events (the same value:
   * no change). `reloadOnSnapshot` loads it again after a fresh snapshot, whose gap no batch covers.
   */
  const followed = <V, E>(
    load: (client: Client, get: Atom.AtomContext) => Effect.Effect<V, E>,
    apply: (value: V, events: ReadonlyArray<CelloEvent>, synced: Synced) => V,
    options: { readonly reloadOnSnapshot?: boolean } = {},
  ) =>
    runtime.atom((get) => {
      if (options.reloadOnSnapshot) get(epochAtom)
      return Stream.unwrap(
        Effect.gen(function* () {
          // Listen before `load` starts: a batch that arrives while it runs waits here, then goes through
          // `apply`, which skips what the loaded value already has. Listening after would lose it. Both
          // end with the stream, so a failed `load` leaves nothing queueing batches for nobody.
          const changes = yield* Effect.acquireRelease(Queue.unbounded<Synced>(), Queue.shutdown)
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              get.registry.subscribe(syncedAtom, (synced) => {
                if (AsyncResult.isSuccess(synced)) Queue.offerUnsafe(changes, synced.value)
              })),
            (cancel) => Effect.sync(cancel),
          )
          const first = yield* load(yield* CelloClient, get)
          return Stream.concat(
            Stream.make(first),
            Stream.fromQueue(changes).pipe(
              Stream.mapAccum(
                () => first,
                (value: V, synced: Synced) => {
                  const next = apply(value, synced.batch, synced)
                  return [next, next === value ? [] : [next]] as const
                },
              ),
            ),
          )
        }),
      )
    })

  /** `activity.list`'s input for a query: its source's actors as the board knows them now. */
  const activityInput = Effect.fnUntraced(function* (get: Atom.AtomContext, query: ActivityQuery) {
    const actorIds = query.source === undefined ? undefined : actorIdsOf((yield* get.resultOnce(syncedAtom)).state, query.source)
    return { project: { key: query.project }, ...(actorIds ? { actorIds } : {}) }
  })

  /**
   * A project's activity (CEL-45), by its key: page one, then each new change on top as it arrives, marked
   * live (`activityRows` turns it into rows). `source` keeps only that source's changes. Loaded again after
   * a fresh snapshot.
   */
  const activityFamily = Atom.family((query: ActivityQuery) =>
    followed(
      (c, get) => activityInput(get, query).pipe(Effect.flatMap((input) => c["activity.list"](input)), Effect.map(feedOf)),
      (feed, events, synced) => {
        const project = projectByKey(synced.state, query.project)
        const actorIds = query.source === undefined ? undefined : actorIdsOf(synced.state, query.source)
        return project ? withLive(feed, events, { projectId: project.id, actorIds }) : feed
      },
      { reloadOnSnapshot: true },
    ))

  /** An older page of a project's activity, read once: `before` is the feed's `next`, then each page's. */
  const activityPageFamily = Atom.family((query: ActivityQuery & { readonly before: number }) =>
    runtime.atom((get) =>
      Effect.gen(function* () {
        const input = yield* activityInput(get, query)
        return yield* (yield* CelloClient)["activity.list"]({ ...input, before: query.before })
      })
    ))

  /** A task's comments. */
  const commentsFamily = Atom.family((taskId: string) =>
    followed((c) => c["comment.list"]({ taskId }), (list, events) => applyCommentEvents(list, taskId, events)))

  /**
   * The server's version of one task. It changes only when that task does, and an optimistic edit
   * (which bumps the shown version early) doesn't touch it.
   */
  const syncedVersionFamily = Atom.family((taskId: string) =>
    Atom.make((get) => {
      const synced = get(syncedAtom)
      return AsyncResult.isSuccess(synced) ? synced.value.state.tasks[taskId]?.version : undefined
    }))

  /** A task's history, fetched again whenever the server changes the task or its comments. */
  const historyFamily = Atom.family((taskId: string) =>
    runtime.atom((get) => {
      const version = get(syncedVersionFamily(taskId))
      get(commentsFamily(taskId))
      return Effect.gen(function* () {
        void version
        const client = yield* CelloClient
        return yield* client["task.history"]({ id: taskId })
      })
    }),
  )

  /**
   * Which build the server runs (CEL-160): its commit and web build time, "" until known. A release is a
   * build the server records when it starts, so a new answer here means a thread may have a new release.
   * Asked again on each reconnect, but the same build gives the same text.
   */
  const servedBuildFamily = Atom.make((get) => {
    const build = get(serverBuildAtom)
    return AsyncResult.isSuccess(build) ? `${build.value.commit ?? ""}@${build.value.web?.builtAt ?? ""}` : ""
  })

  /**
   * The builds that name a task (CEL-160), fetched again when the server comes up on a new build (a release).
   * A server without `task.timeline` (older than this build) has none: the thread then shows comments and
   * history lines only.
   */
  const timelineFamily = Atom.family((taskId: string) =>
    runtime.atom((get) => {
      const build = get(servedBuildFamily)
      return Effect.gen(function* () {
        void build
        const client = yield* CelloClient
        return yield* client["task.timeline"]({ id: taskId }).pipe(
          Effect.catchCause(() => Effect.succeed({ releases: [] } satisfies TaskTimeline)),
        )
      })
    }),
  )

  /** The version of a document the server has, by id or by `KEY/slug`; changes when it's republished. */
  const documentVersionFamily = Atom.family((ref: string) =>
    Atom.make((get) => {
      const synced = get(syncedAtom)
      if (!AsyncResult.isSuccess(synced)) return undefined
      const state = synced.value.state
      const slash = ref.indexOf("/")
      if (slash === -1) return state.documents[ref]?.version
      const project = projectByKey(state, ref.slice(0, slash))
      return project ? documentBySlug(state, project.id, ref.slice(slash + 1))?.version : undefined
    }))

  /**
   * A page with its body, by `KEY/slug` (the latest version, fetched again whenever it's republished)
   * or `KEY/slug@3` (that version, fetched once).
   */
  const pageFamily = Atom.family((ref: string) =>
    runtime.atom((get) => {
      const at = ref.lastIndexOf("@")
      const pinned = at === -1 ? undefined : Number(ref.slice(at + 1))
      const page = at === -1 ? ref : ref.slice(0, at)
      const version = pinned === undefined ? get(documentVersionFamily(page)) : pinned
      const slash = page.indexOf("/")
      return Effect.gen(function* () {
        void version
        const client = yield* CelloClient
        return (yield* client["document.get"]({
          project: { key: page.slice(0, slash) },
          slug: page.slice(slash + 1),
          ...(pinned === undefined ? {} : { version: pinned }),
        }))
      })
    }))

  /** A document's versions, newest first, fetched again when it gets a new one. */
  const documentHistoryFamily = Atom.family((documentId: string) =>
    runtime.atom((get) => {
      const version = get(documentVersionFamily(documentId))
      return Effect.gen(function* () {
        void version
        const client = yield* CelloClient
        return (yield* client["document.history"]({ id: documentId }))
      })
    }))

  /**
   * Search results (CEL-43) for a JSON key `{ query, workspaceId, limit }`: one request per query, so
   * the ⌘K bar asks again as you type and keeps showing the last answer while the next one loads. An
   * empty query, or no workspace yet, answers nothing without asking the server.
   */
  const searchFamily = Atom.family((key: string) =>
    runtime.atom(Effect.gen(function* () {
      const { query, workspaceId, limit } = decodeSearchKey(key)
      if (query.trim() === "" || workspaceId === null) return { query, terms: [], key: null, jump: null, groups: [] } satisfies SearchResults
      return yield* (yield* CelloClient)["search.query"]({ query, workspaceId, limit })
    })))

  /**
   * A task the board doesn't hold (another workspace's), by key, as `cello task get` reads it: for the
   * hover card on a link to it (CEL-142). Read once while the card shows; a task the board holds never asks.
   */
  const taskDetailFamily = Atom.family((key: string) =>
    runtime.atom(Effect.gen(function* () {
      return yield* (yield* CelloClient)["task.get"]({ key })
    })))

  return {
    workspaceIdAtom,
    syncedAtom,
    currentAtom,
    pendingAtom,
    boardAtom,
    serverBuildAtom,
    buildsFamily,
    commands,
    commentsFamily,
    historyFamily,
    timelineFamily,
    pageFamily,
    documentHistoryFamily,
    searchFamily,
    taskDetailFamily,
    activityFamily,
    activityPageFamily,
    command,
  }
}

export type CelloAtoms = ReturnType<typeof makeCelloAtoms>
