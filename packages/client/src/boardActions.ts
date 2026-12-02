// The steps the `cello` commands and the MCP tools (CEL-239, CEL-244) share: labels, milestones, reactions, columns,
// projects, workspaces, comments, activity and a page's versions. Each finds what a name means on the board, then
// makes the one write. Failures are CliFailure with the CLI's sentence, where to look next in the caller's words (Hints).
import type { Comment, KnownStatusCategory, Label, LabelGroup, Milestone, ProjectRef, Status } from "@cello/contract/entities"
import { colorFromSeed } from "@cello/domain/color"
import { findMilestone } from "@cello/domain/milestone"
import { findNamed, nameProblemText } from "@cello/domain/names"
import { liveStatuses } from "@cello/domain/status"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import { type CelloClient, newCommandId } from "./client.ts"
import { author } from "./output/format.ts"
import { CliFailure, namedText } from "./output/errors.ts"
import { reactTarget } from "./output/tasks.ts"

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
}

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
export const createLabel = (client: Client, ref: ProjectRef, name: string, fields: LabelFields, hints: Hints) =>
  Effect.gen(function* () {
    const { project } = yield* client["label.list"]({ project: ref })
    return yield* labelInvalid(hints)(client["label.create"]({
      commandId: newCommandId(),
      projectId: project.id,
      name,
      color: fields.color ?? colorFromSeed(name.trim().toLowerCase()),
      ...(fields.group === undefined ? {} : { group: fields.group }),
    }))
  })

/** Recolour, rename or regroup the label named `name`. */
export const updateLabel = (client: Client, ref: ProjectRef, name: string, fields: LabelFields & { readonly rename?: string | undefined }, hints: Hints) =>
  Effect.gen(function* () {
    const { found } = yield* labelNamed(client, ref, name, hints)
    return yield* labelInvalid(hints)(client["label.update"]({
      commandId: newCommandId(),
      id: found.label.id,
      ...(fields.color === undefined ? {} : { color: fields.color }),
      ...(fields.rename === undefined ? {} : { name: fields.rename }),
      ...(fields.group === undefined ? {} : { group: fields.group }),
    }))
  })

/** Archive the label named `name`: the write, how many tasks carry it, and the project's key. */
export const archiveLabel = (client: Client, ref: ProjectRef, name: string, hints: Hints) =>
  Effect.gen(function* () {
    const { list, found } = yield* labelNamed(client, ref, name, hints)
    const written = yield* client["label.archive"]({ commandId: newCommandId(), id: found.label.id })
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
export const createMilestone = (client: Client, ref: ProjectRef, name: string, fields: MilestoneFields) =>
  Effect.gen(function* () {
    const { project } = yield* client["milestone.list"]({ project: ref })
    return yield* client["milestone.create"]({
      commandId: newCommandId(),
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
      commandId: newCommandId(),
      id: found.id,
      ...(fields.rename === undefined ? {} : { name: fields.rename }),
      ...(fields.goal === undefined ? {} : { goal: fields.goal }),
      ...(fields.due === undefined ? {} : { targetDate: fields.due }),
      ...(below === undefined ? {} : { after: below }),
      ...(above === undefined ? {} : { before: above }),
    })
  })

/** Close or reopen the milestone named `name`; doing it twice changes nothing. */
export const setMilestoneState = (client: Client, ref: ProjectRef, name: string, closing: boolean) =>
  Effect.gen(function* () {
    const { found, progress } = yield* milestoneIn(client, ref, name)
    const written = yield* client[closing ? "milestone.close" : "milestone.reopen"]({ commandId: newCommandId(), id: found.id })
    return { written, progress }
  })

/** React to a comment on task `key` (an id, or `last`) as `source`, or take the reaction back. */
export const reactToComment = (
  client: Client,
  input: { readonly key: string; readonly comment: string; readonly emoji: string; readonly remove: boolean; readonly source: string | null },
  hints: Hints,
) =>
  Effect.gen(function* () {
    const detail = yield* client["task.get"]({ key: input.key })
    const target = reactTarget(detail, input.comment, input.source, `${hints.taskGet(detail.task.key)} shows each comment with its id.`)
    if (typeof target === "string") return yield* new CliFailure({ message: target })
    const written = yield* client["comment.react"]({ commandId: newCommandId(), commentId: target.id, emoji: input.emoji, on: !input.remove })
    return { written, detail, target }
  })

// ── columns ─────────────────────────────────────────────────────────────────────────────────────

/** The project's workspace's live columns, in order (columns are the workspace's, shared by its projects). */
export const columnsOf = (client: Client, ref: ProjectRef) =>
  Effect.map(client["context"]({ project: ref }), (ctx) => ({ project: ctx.project, columns: liveStatuses(ctx.statuses) }))

/** A live column by name (any case), or a failure listing them. */
const columnOrFail = (columns: ReadonlyArray<Status>, name: string) => {
  const match = findNamed("status", columns, name)
  if ("found" in match) return Effect.succeed(match.found)
  return Effect.fail(new CliFailure({ message: `${nameProblemText(match.problem, { word: "column" })}. Columns: ${match.problem.names.join(", ")}.` }))
}

/** Whether the workspace has a live column by that name: column_save creates or updates by it. */
export const findColumn = (client: Client, ref: ProjectRef, name: string) =>
  Effect.map(columnsOf(client, ref), ({ columns }): Status | undefined => {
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

/** The RPC's neighbours for "before X" and "after X": the column that ends up after it, and the one before it. */
const placeAmong = (columns: ReadonlyArray<Status>, fields: ColumnFields) =>
  Effect.gen(function* () {
    const next = fields.before === undefined ? undefined : (yield* columnOrFail(columns, fields.before)).id
    const previous = fields.after === undefined ? undefined : (yield* columnOrFail(columns, fields.after)).id
    return { ...(previous === undefined ? {} : { before: previous }), ...(next === undefined ? {} : { after: next }) }
  })

const columnChanges = (fields: ColumnFields) => ({
  ...(fields.color === undefined ? {} : { color: fields.color }),
  ...(fields.category === undefined ? {} : { category: fields.category }),
  ...(fields.hidden === undefined ? {} : { hidden: fields.hidden }),
})

/** A new column in the project's workspace: Active unless `category` says otherwise, last unless placed; without a colour, one picked from the name. */
export const createColumn = (client: Client, ref: ProjectRef, name: string, fields: ColumnFields) =>
  Effect.gen(function* () {
    const { project, columns } = yield* columnsOf(client, ref)
    return yield* client["status.create"]({
      commandId: newCommandId(),
      workspaceId: project.workspaceId,
      name,
      ...columnChanges(fields),
      color: fields.color ?? colorFromSeed(name.trim().toLowerCase()),
      ...(yield* placeAmong(columns, fields)),
    })
  })

/** Rename, recolour, change the kind of, hide or show, or move the column named `name`. */
export const editColumn = (client: Client, ref: ProjectRef, name: string, fields: ColumnFields & { readonly rename?: string | undefined }) =>
  Effect.gen(function* () {
    const { columns } = yield* columnsOf(client, ref)
    const found = yield* columnOrFail(columns, name)
    return yield* client["status.update"]({
      commandId: newCommandId(),
      id: found.id,
      ...(fields.rename === undefined ? {} : { name: fields.rename }),
      ...columnChanges(fields),
      ...(yield* placeAmong(columns, fields)),
    })
  })

/**
 * Delete the column named `name`; its tasks, in every project of the workspace, go to the end of `moveTo` first. One with
 * tasks and no `moveTo` is refused, saying which flag or field names it.
 */
export const deleteColumn = (client: Client, ref: ProjectRef, name: string, moveTo: string | undefined, hints: Hints) =>
  Effect.gen(function* () {
    const { columns } = yield* columnsOf(client, ref)
    const found = yield* columnOrFail(columns, name)
    const target = moveTo === undefined ? undefined : yield* columnOrFail(columns, moveTo)
    const written = yield* client["status.delete"]({ commandId: newCommandId(), id: found.id, ...(target ? { moveTo: target.id } : {}) }).pipe(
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

/** A new project, with no repository (`cello init` links one): in the workspace named `workspace`, else the first one. */
export const createProject = (
  client: Client,
  input: ProjectFields & { readonly name: string; readonly key?: string | undefined; readonly workspace?: string | undefined },
) =>
  Effect.gen(function* () {
    const { workspaces } = yield* client["snapshot.get"]({})
    const match = input.workspace === undefined ? { found: workspaces[0]! } : findNamed("workspace", workspaces, input.workspace)
    if (!("found" in match)) return yield* new CliFailure({ message: namedText(match.problem) })
    const created = yield* client["project.create"]({
      commandId: newCommandId(),
      workspaceId: match.found.id,
      name: input.name,
      color: input.color ?? colorFromSeed(input.name.trim().toLowerCase()),
      ...(input.key === undefined ? {} : { key: input.key }),
    })
    // project.create takes no description: it's the second write.
    if (input.description === undefined) return created
    return yield* client["project.update"]({ commandId: newCommandId(), id: created.result.id, description: input.description })
  })

/** Rename the project, or change its colour or description. */
export const editProject = (client: Client, ref: ProjectRef, fields: ProjectFields & { readonly name?: string | undefined }) =>
  Effect.gen(function* () {
    const { project } = yield* client["label.list"]({ project: ref })
    return yield* client["project.update"]({
      commandId: newCommandId(),
      id: project.id,
      ...(fields.name === undefined ? {} : { name: fields.name }),
      ...(fields.color === undefined ? {} : { color: fields.color }),
      ...(fields.description === undefined ? {} : { description: fields.description }),
    })
  })

/** A new workspace; a name another one has, in any case, is refused. */
export const createWorkspace = (client: Client, name: string) =>
  Effect.gen(function* () {
    const { workspaces } = yield* client["snapshot.get"]({})
    const taken = findNamed("workspace", workspaces, name)
    if ("found" in taken) return yield* new CliFailure({ message: `There's already a workspace named "${taken.found.name}".` })
    return yield* client["workspace.create"]({ commandId: newCommandId(), name })
  })

// ── comments ────────────────────────────────────────────────────────────────────────────────────

/**
 * One of your own comments on task `key`: by id, or `last` (your newest). Another's is refused: an agent edits and
 * deletes only what it wrote, as the human does on the board.
 */
const ownComment = (client: Client, key: string, wanted: string, source: string | null, hints: Hints) =>
  Effect.gen(function* () {
    const detail = yield* client["task.get"]({ key })
    const mine = (c: Comment) => detail.actors.some((a) => a.id === c.actorId && a.kind === "agent" && a.client === source)
    const how = `${hints.taskGet(detail.task.key)} shows each comment with its id.`
    const target = wanted.toLowerCase() === "last" ? detail.comments.findLast(mine) : detail.comments.find((c) => c.id === wanted)
    if (target === undefined) {
      return yield* new CliFailure({
        message: wanted.toLowerCase() === "last" ? `You haven't commented on ${detail.task.key}. ${how}` : `No comment ${wanted} on ${detail.task.key}. ${how}`,
      })
    }
    if (!mine(target)) return yield* new CliFailure({ message: `That comment is ${author(detail.actors, target.actorId)}'s: you can edit or delete only your own.` })
    return { detail, target }
  })

export interface CommentRef {
  readonly key: string
  /** The comment's id, or `last`. */
  readonly comment: string
  readonly source: string | null
}

/** Replace the text of one of your comments. */
export const editComment = (client: Client, input: CommentRef & { readonly body: string }, hints: Hints) =>
  Effect.gen(function* () {
    const { detail, target } = yield* ownComment(client, input.key, input.comment, input.source, hints)
    return { written: yield* client["comment.edit"]({ commandId: newCommandId(), id: target.id, body: input.body }), detail }
  })

/** Delete one of your comments. */
export const deleteComment = (client: Client, input: CommentRef, hints: Hints) =>
  Effect.gen(function* () {
    const { detail, target } = yield* ownComment(client, input.key, input.comment, input.source, hints)
    return { written: yield* client["comment.delete"]({ commandId: newCommandId(), id: target.id }), detail }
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
