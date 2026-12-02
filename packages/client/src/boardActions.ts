// The label, milestone and reaction steps the `cello` commands and the MCP tools (CEL-239) share: each finds what a
// name means on the board, then makes the one write. Failures are CliFailure with the CLI's sentence, where to look
// next in the caller's words (Hints).
import type { Label, LabelGroup, Milestone, ProjectRef } from "@cello/contract/entities"
import { colorFromSeed } from "@cello/domain/color"
import { findMilestone } from "@cello/domain/milestone"
import { findNamed } from "@cello/domain/names"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import { type CelloClient, newCommandId } from "./client.ts"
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
