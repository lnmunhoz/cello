// The steps the `cello` commands and the MCP tools (CEL-239, CEL-244) share: labels, milestones, reactions, columns,
// projects, workspaces, comments, activity and a page's versions. Each finds what a name means on the board, then
// makes the one write. Failures are CliFailure with the CLI's sentence, where to look next in the caller's words (Hints).
// Each write's command id comes from `ids`: fresh for the CLI and `cello mcp`, Cello chat's tool call's for chat.
import type { KnownStatusCategory, Label, LabelGroup, Milestone, ProjectRef, Status } from "@cello/contract/entities"
import { colorFromSeed } from "@cello/domain/color"
import { findMilestone } from "@cello/domain/milestone"
import { findNamed, nameProblemText } from "@cello/domain/names"
import { liveStatuses } from "@cello/domain/status"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import { type CelloClient, newCommandId } from "./client.ts"
import { describeFailure } from "./commands/describeError.ts"
import { CliFailure, namedText } from "./output/errors.ts"
import { ownComment, reactTarget } from "./output/tasks.ts"

type Client = CelloClient["Service"]

/** Where to look next, in the caller's words: the CLI names its commands and flags, the MCP tools their tools and fields. */
export interface Hints {
  /** What lists every label, archived ones too: "`cello label list`". */
  readonly labelList: string
  /** The colour's flag or field: "--color". */
  readonly color: string
  /** What shows a task's comments with their ids: "`cello task get CEL-1`". */
  readonly taskGet: (key: string) => string
  /** The flag or field naming where a deleted column's tasks go: "--move-to". */
  readonly moveTo: string
  /** What a column edit can change: "--name, --color …, --before or --after another column". */
  readonly columnEdit: string
  /** What a project edit can change: "--name, --color …, --description, or several". */
  readonly projectEdit: string
}

/**
 * A write's command id, by its RPC, asked for just before the write: a retry with the same id returns the stored result
 * instead of writing again, and a failure here (Cello chat's Stop) means the write never starts.
 */
export type WriteIds = (rpc: string) => Effect.Effect<string, CliFailure>

/** A new id for every write: the CLI's and `cello mcp`'s. */
export const freshIds: WriteIds = () => Effect.sync(newCommandId)

/** A new item's colour when none is given: one picked from its name. */
const seedColor = (name: string) => colorFromSeed(name.trim().toLowerCase())

/** The project's labels with counts, and one of them by name (any case, archived ones too), or a failure listing them. */
export const labelNamed = (client: Client, ref: ProjectRef, name: string, hints: Hints) =>
  Effect.gen(function* () {
    const list = yield* client["label.list"]({ project: ref })
    const match = findNamed("label", list.labels.map((l) => ({ ...l, name: l.label.name })), name)
    if ("found" in match) return { list, found: match.found }
    return yield* new CliFailure({ message: `${namedText(match.problem)} ${hints.labelList} shows them all.` })
  })

/** A taken name or a bad colour explained, with what to do; other failures pass through. */
const labelInvalid = (hints: Hints) => <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catchIf(
    effect,
    (e): e is Extract<E, { readonly _tag: "Invalid" }> & { readonly field: string; readonly reason: string } => Predicate.isTagged(e, "Invalid"),
    (e) => Effect.fail(new CliFailure({
      message: e.field === "color"
        ? `${hints.color} must be a colour like #3B82F6.`
        : `${e.reason.charAt(0).toUpperCase()}${e.reason.slice(1)}. Nothing was changed; ${hints.labelList} shows every label, archived ones too.`,
    })),
  )

export interface LabelFields {
  readonly color?: string | undefined
  readonly group?: LabelGroup | undefined
}

/** A new label in the project; without a colour, one picked from the name. */
export const createLabel = (client: Client, ref: ProjectRef, name: string, fields: LabelFields, hints: Hints, ids = freshIds) =>
  Effect.gen(function* () {
    const { project } = yield* client["label.list"]({ project: ref })
    return yield* labelInvalid(hints)(client["label.create"]({
      commandId: yield* ids("label.create"),
      projectId: project.id,
      name,
      color: fields.color ?? seedColor(name),
      ...(fields.group === undefined ? {} : { group: fields.group }),
    }))
  })

/** Recolour, rename or regroup the label named `name`. */
export const updateLabel = (
  client: Client,
  ref: ProjectRef,
  name: string,
  fields: LabelFields & { readonly rename?: string | undefined },
  hints: Hints,
  ids = freshIds,
) =>
  Effect.gen(function* () {
    const { found } = yield* labelNamed(client, ref, name, hints)
    return yield* labelInvalid(hints)(client["label.update"]({
      commandId: yield* ids("label.update"),
      id: found.label.id,
      ...(fields.color === undefined ? {} : { color: fields.color }),
      ...(fields.rename === undefined ? {} : { name: fields.rename }),
      ...(fields.group === undefined ? {} : { group: fields.group }),
    }))
  })

/** Archive the label named `name`: the write, how many tasks carry it, and the project's key. */
export const archiveLabel = (client: Client, ref: ProjectRef, name: string, hints: Hints, ids = freshIds) =>
  Effect.gen(function* () {
    const { list, found } = yield* labelNamed(client, ref, name, hints)
    const written = yield* client["label.archive"]({ commandId: yield* ids("label.archive"), id: found.label.id })
    return { written, tasks: found.tasks, projectKey: list.project.key }
  })

/** Whether the project has a label by that name (any case, archived ones too): label_save creates or updates by it. */
export const findLabel = (client: Client, ref: ProjectRef, name: string) =>
  Effect.map(client["label.list"]({ project: ref }), (list): Label | undefined => {
    const match = findNamed("label", list.labels.map((l) => l.label), name)
    return "found" in match ? match.found : undefined
  })

/** A milestone of the project by name (`none`: no milestone, where allowed), or a failure with the names and close matches. */
export const milestoneOrFail = (milestones: ReadonlyArray<Milestone>, name: string, projectKey: string, allowNone: boolean) => {
  const match = findMilestone(milestones, name, { projectKey, allowNone })
  return "found" in match ? Effect.succeed(match.found) : Effect.fail(new CliFailure({ message: `${match.problem}.` }))
}

/** The milestone of that name, or undefined when there's none. */
export const findMilestoneNamed = (client: Client, ref: ProjectRef, name: string) =>
  Effect.map(client["milestone.list"]({ project: ref }), (list): Milestone | undefined => {
    const match = findMilestone(list.milestones.map((s) => s.milestone), name, { projectKey: list.project.key, allowNone: false })
    return "found" in match ? match.found ?? undefined : undefined
  })

/** The project's milestones with progress, and one of them by name, or a failure listing them. */
export const milestoneIn = (client: Client, ref: ProjectRef, name: string) =>
  Effect.gen(function* () {
    const list = yield* client["milestone.list"]({ project: ref })
    const found = yield* milestoneOrFail(list.milestones.map((s) => s.milestone), name, list.project.key, false)
    return { list, found: found!, progress: list.milestones.find((s) => s.milestone.id === found!.id)!.progress }
  })

export interface MilestoneFields {
  readonly goal?: string | undefined
  /** A date like 2026-12-01; null clears it. */
  readonly due?: string | null | undefined
}

/** A new milestone, last in the project's order. */
export const createMilestone = (client: Client, ref: ProjectRef, name: string, fields: MilestoneFields, ids = freshIds) =>
  Effect.gen(function* () {
    const { project } = yield* client["milestone.list"]({ project: ref })
    return yield* client["milestone.create"]({
      commandId: yield* ids("milestone.create"),
      projectId: project.id,
      name,
      ...(fields.goal === undefined ? {} : { goal: fields.goal }),
      ...(fields.due === undefined ? {} : { targetDate: fields.due }),
    })
  })

/** Rename the milestone named `name`, change its goal or date, or move it right before or after another. */
export const editMilestone = (
  client: Client,
  ref: ProjectRef,
  name: string,
  fields: MilestoneFields & { readonly rename?: string | undefined; readonly before?: string | undefined; readonly after?: string | undefined },
  ids = freshIds,
) =>
  Effect.gen(function* () {
    const { list, found } = yield* milestoneIn(client, ref, name)
    const all = list.milestones.map((s) => s.milestone)
    const neighbor = (value: string | undefined) =>
      value === undefined ? Effect.succeed(undefined) : Effect.map(milestoneOrFail(all, value, list.project.key, false), (m) => m!.id)
    // "before M2": M2 comes right below it; "after M2": right above.
    const below = yield* neighbor(fields.before)
    const above = yield* neighbor(fields.after)
    return yield* client["milestone.update"]({
      commandId: yield* ids("milestone.update"),
      id: found.id,
      ...(fields.rename === undefined ? {} : { name: fields.rename }),
      ...(fields.goal === undefined ? {} : { goal: fields.goal }),
      ...(fields.due === undefined ? {} : { targetDate: fields.due }),
      ...(below === undefined ? {} : { after: below }),
      ...(above === undefined ? {} : { before: above }),
    })
  })

/** Close or reopen the milestone named `name`; doing it twice changes nothing. */
export const setMilestoneState = (client: Client, ref: ProjectRef, name: string, closing: boolean, ids = freshIds) =>
  Effect.gen(function* () {
    const { found, progress } = yield* milestoneIn(client, ref, name)
    const rpc = closing ? "milestone.close" : "milestone.reopen"
    const written = yield* client[rpc]({ commandId: yield* ids(rpc), id: found.id })
    return { written, progress }
  })

/** React to a comment on task `key` (an id, or `last`) as `source`, or take the reaction back. */
export const reactToComment = (
  client: Client,
  input: { readonly key: string; readonly comment: string; readonly emoji: string; readonly remove: boolean; readonly source: string | null },
  hints: Hints,
  ids = freshIds,
) =>
  Effect.gen(function* () {
    const detail = yield* client["task.get"]({ key: input.key })
    const target = reactTarget(detail, input.comment, input.source, `${hints.taskGet(detail.task.key)} shows each comment with its id.`)
    if (typeof target === "string") return yield* new CliFailure({ message: target })
    const written = yield* client["comment.react"]({ commandId: yield* ids("comment.react"), commentId: target.id, emoji: input.emoji, on: !input.remove })
    return { written, detail, target }
  })

// ── columns ─────────────────────────────────────────────────────────────────────────────────────

/** Whose columns: a project's workspace's, or a workspace's by id (Cello chat on All projects, a workspace with no projects yet). */
export type ColumnScope = ProjectRef | { readonly workspaceId: string }

/** The workspace's live columns, in order (columns are the workspace's, shared by its projects). */
export const columnsOf = (client: Client, scope: ColumnScope) =>
  "workspaceId" in scope
    ? Effect.map(client["snapshot.get"]({ scope: { workspaceId: scope.workspaceId } }), (s) => ({ workspaceId: scope.workspaceId, columns: liveStatuses(s.statuses) }))
    : Effect.map(client["context"]({ project: scope }), (ctx) => ({ workspaceId: ctx.project.workspaceId, columns: liveStatuses(ctx.statuses) }))

/** A live column by name (any case), or a failure listing them. */
const columnOrFail = (columns: ReadonlyArray<Status>, name: string) => {
  const match = findNamed("status", columns, name)
  if ("found" in match) return Effect.succeed(match.found)
  return Effect.fail(new CliFailure({ message: `${nameProblemText(match.problem, { word: "column" })}. Columns: ${match.problem.names.join(", ")}.` }))
}

/** Whether the workspace has a live column by that name: column_save creates or updates by it. */
export const findColumn = (client: Client, scope: ColumnScope, name: string) =>
  Effect.map(columnsOf(client, scope), ({ columns }): Status | undefined => {
    const match = findNamed("status", columns, name)
    return "found" in match ? match.found : undefined
  })

export interface ColumnFields {
  readonly color?: string | undefined
  readonly category?: KnownStatusCategory | undefined
  readonly hidden?: boolean | undefined
  /** Put it right before this column (to its left). */
  readonly before?: string | undefined
  /** Put it right after this column (to its right). */
  readonly after?: string | undefined
}

/**
 * The RPC's neighbours for "before X" and "after X": the column that ends up after it, and the one before it. The
 * column itself as a neighbour, or neighbours in the wrong order, is refused here by name, where the board would by id.
 */
const placeAmong = (columns: ReadonlyArray<Status>, fields: ColumnFields, self: Status | null = null) =>
  Effect.gen(function* () {
    const next = fields.before === undefined ? undefined : yield* columnOrFail(columns, fields.before)
    const previous = fields.after === undefined ? undefined : yield* columnOrFail(columns, fields.after)
    if (self !== null && (next?.id === self.id || previous?.id === self.id)) return yield* new CliFailure({ message: `${self.name} can't go before or after itself.` })
    if (next !== undefined && previous !== undefined && columns.indexOf(previous) >= columns.indexOf(next)) {
      return yield* new CliFailure({ message: `${previous.name} must come before ${next.name}: after names the column to its left, before the one to its right.` })
    }
    return { ...(previous === undefined ? {} : { before: previous.id }), ...(next === undefined ? {} : { after: next.id }) }
  })

const columnChanges = (fields: ColumnFields) => ({
  ...(fields.color === undefined ? {} : { color: fields.color }),
  ...(fields.category === undefined ? {} : { category: fields.category }),
  ...(fields.hidden === undefined ? {} : { hidden: fields.hidden }),
})

/** A new column in the project's workspace: Active unless `category` says otherwise, last unless placed; without a colour, one picked from the name. */
export const createColumn = (client: Client, scope: ColumnScope, name: string, fields: ColumnFields, ids = freshIds) =>
  Effect.gen(function* () {
    const { workspaceId, columns } = yield* columnsOf(client, scope)
    return yield* client["status.create"]({
      commandId: yield* ids("status.create"),
      workspaceId,
      name,
      ...columnChanges(fields),
      color: fields.color ?? seedColor(name),
      ...(yield* placeAmong(columns, fields)),
    })
  })

/** Rename, recolour, change the kind of, hide or show, or move the column named `name`; with nothing to change, refused. */
export const editColumn = (
  client: Client,
  scope: ColumnScope,
  name: string,
  fields: ColumnFields & { readonly rename?: string | undefined },
  hints: Hints,
  ids = freshIds,
) =>
  Effect.gen(function* () {
    const { rename, color, category, hidden, before, after } = fields
    if ([rename, color, category, hidden, before, after].every((v) => v === undefined)) {
      return yield* new CliFailure({ message: `Say what to change: ${hints.columnEdit}.` })
    }
    const { columns } = yield* columnsOf(client, scope)
    const found = yield* columnOrFail(columns, name)
    const place = yield* placeAmong(columns, fields, found)
    return yield* client["status.update"]({
      commandId: yield* ids("status.update"),
      id: found.id,
      ...(fields.rename === undefined ? {} : { name: fields.rename }),
      ...columnChanges(fields),
      ...place,
    })
  })

/**
 * Delete the column named `name`; its tasks, in every project of the workspace, go to the end of `moveTo` first. One with
 * tasks and no `moveTo` is refused, saying which flag or field names it.
 */
export const deleteColumn = (client: Client, scope: ColumnScope, name: string, moveTo: string | undefined, hints: Hints, ids = freshIds) =>
  Effect.gen(function* () {
    const { columns } = yield* columnsOf(client, scope)
    const found = yield* columnOrFail(columns, name)
    const target = moveTo === undefined ? undefined : yield* columnOrFail(columns, moveTo)
    const written = yield* client["status.delete"]({ commandId: yield* ids("status.delete"), id: found.id, ...(target ? { moveTo: target.id } : {}) }).pipe(
      Effect.catchIf(
        (e) => target === undefined && Predicate.isTagged(e, "Invalid") && e.field === "moveTo",
        () => Effect.fail(new CliFailure({ message: `${found.name} has tasks: ${hints.moveTo} names the column they go to. Nothing was changed.` })),
      ),
    )
    return { written, movedTo: target ?? null }
  })

// ── projects and workspaces ─────────────────────────────────────────────────────────────────────

export interface ProjectFields {
  readonly color?: string | undefined
  readonly description?: string | undefined
}

/**
 * A new project, with no repository (`cello init` links one): in the workspace named `workspace`, else the first one.
 * project.create takes no description, so it's a second write; when that one fails, the project exists and the failure
 * says so, so a retry doesn't make it twice.
 */
export const createProject = (
  client: Client,
  input: ProjectFields & { readonly name: string; readonly key?: string | undefined; readonly workspace?: string | undefined },
  ids = freshIds,
) =>
  Effect.gen(function* () {
    const { workspaces } = yield* client["snapshot.get"]({})
    const match = input.workspace === undefined ? { found: workspaces[0]! } : findNamed("workspace", workspaces, input.workspace)
    if (!("found" in match)) return yield* new CliFailure({ message: namedText(match.problem) })
    const created = yield* client["project.create"]({
      commandId: yield* ids("project.create"),
      workspaceId: match.found.id,
      name: input.name,
      color: input.color ?? seedColor(input.name),
      ...(input.key === undefined ? {} : { key: input.key }),
    })
    if (input.description === undefined) return created
    const { key, name } = created.result
    const describe = Effect.flatMap(ids("project.update"), (commandId) => client["project.update"]({ commandId, id: created.result.id, description: input.description }))
    return yield* describe.pipe(
      Effect.catch((error) => {
        const why = Predicate.isTagged(error, "CliFailure") ? error.message : `${describeFailure(error)}.`
        return Effect.fail(new CliFailure({ message: `Created project ${key} · ${name}, but setting its description failed: ${why} Don't create it again: edit ${key} to set it.` }))
      }),
    )
  })

/** Rename the project, or change its colour or description; with nothing to change, refused. */
export const editProject = (client: Client, ref: ProjectRef, fields: ProjectFields & { readonly name?: string | undefined }, hints: Hints, ids = freshIds) =>
  Effect.gen(function* () {
    if (fields.name === undefined && fields.color === undefined && fields.description === undefined) {
      return yield* new CliFailure({ message: `Say what to change: ${hints.projectEdit}.` })
    }
    const { project } = yield* client["label.list"]({ project: ref })
    return yield* client["project.update"]({
      commandId: yield* ids("project.update"),
      id: project.id,
      ...(fields.name === undefined ? {} : { name: fields.name }),
      ...(fields.color === undefined ? {} : { color: fields.color }),
      ...(fields.description === undefined ? {} : { description: fields.description }),
    })
  })

/** A new workspace; a name another one has, in any case, is refused. */
export const createWorkspace = (client: Client, name: string, ids = freshIds) =>
  Effect.gen(function* () {
    const { workspaces } = yield* client["snapshot.get"]({})
    const taken = findNamed("workspace", workspaces, name)
    if ("found" in taken) return yield* new CliFailure({ message: `There's already a workspace named "${taken.found.name}".` })
    return yield* client["workspace.create"]({ commandId: yield* ids("workspace.create"), name })
  })

// ── comments ────────────────────────────────────────────────────────────────────────────────────

/** One of your own comments on task `key` (ownComment), with the task. */
const ownCommentOn = (client: Client, key: string, wanted: string, source: string | null, hints: Hints) =>
  Effect.gen(function* () {
    const detail = yield* client["task.get"]({ key })
    const target = ownComment(detail, wanted, source, `${hints.taskGet(detail.task.key)} shows each comment with its id.`)
    if (typeof target === "string") return yield* new CliFailure({ message: target })
    return { detail, target }
  })

export interface CommentRef {
  readonly key: string
  /** The comment's id, or `last`. */
  readonly comment: string
  readonly source: string | null
}

/** Replace the text of one of your comments. */
export const editComment = (client: Client, input: CommentRef & { readonly body: string }, hints: Hints, ids = freshIds) =>
  Effect.gen(function* () {
    const { detail, target } = yield* ownCommentOn(client, input.key, input.comment, input.source, hints)
    return { written: yield* client["comment.edit"]({ commandId: yield* ids("comment.edit"), id: target.id, body: input.body }), detail }
  })

/** Delete one of your comments. */
export const deleteComment = (client: Client, input: CommentRef, hints: Hints, ids = freshIds) =>
  Effect.gen(function* () {
    const { detail, target } = yield* ownCommentOn(client, input.key, input.comment, input.source, hints)
    return { written: yield* client["comment.delete"]({ commandId: yield* ids("comment.delete"), id: target.id }), detail }
  })

// ── reads ───────────────────────────────────────────────────────────────────────────────────────

/** A page of the project's activity, with the board's names for it (its tasks, columns, labels, milestones, pages, people). */
export const activityOf = (client: Client, ref: ProjectRef, page: { readonly limit?: number | undefined; readonly before?: number | undefined }) =>
  Effect.gen(function* () {
    const { project } = yield* client["label.list"]({ project: ref })
    const activity = yield* client["activity.list"]({
      project: ref,
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.before === undefined ? {} : { before: page.before }),
    })
    return { activity, board: yield* client["snapshot.get"]({ scope: { projectId: project.id } }) }
  })

/** Every version of the page `slug`, newest first. */
export const docHistory = (client: Client, ref: ProjectRef, slug: string) =>
  Effect.gen(function* () {
    const doc = yield* client["document.get"]({ project: ref, slug })
    return { doc, versions: yield* client["document.history"]({ id: doc.id }) }
  })
