// A write call's card (CEL-153), from the board as it is now: each task read for its version and its fields, each
// name resolved. Nothing is written. A name that matches nothing, a key that isn't there, or a change the board
// would refuse fails here, and the call is refused with that sentence instead of a card. The preview also gives the
// input the card stands for: a label the task already has is dropped, a create names the project it showed, and a
// change carries the version of each task it showed. A write that isn't a task's gets a plain card (CEL-244): one
// row, a line per field it sets, its input as sent.
import type { BoardApproval } from "@cello/domain/chat"
import { closedMilestoneReason } from "@cello/domain/milestone"
import { nameOf, PRIORITY_LABELS } from "@cello/domain/names"
import { defaultStatus } from "@cello/domain/status"
import { parseTaskKey } from "@cello/domain/taskKey"
import { andList, plural } from "@cello/domain/words"
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Milestone, Task } from "@cello/contract/entities"
import { linksIn } from "@cello/text/linkify"
import { type CelloTool, decodeInput, TASK_INPUTS } from "@cello/mcp/tools"
import * as Effect from "effect/Effect"
import type * as Schema from "effect/Schema"
import { type Limits, TaskActions } from "@cello/client/TaskActions"
import type { ChatScope } from "./boardContext.ts"
import { cut, oneLine, projectRef, ToolProblem } from "./tools.ts"

/** The task writes, which get rich cards: their rows can be unchecked. */
export type TaskTool = keyof typeof TASK_INPUTS
/**
 * Each task write's input. Code generic over the tool looks its input up in records keyed by tool (TS #47109), so
 * the input's type follows the tool without a cast.
 */
type TaskInputs = { [K in TaskTool]: (typeof TASK_INPUTS)[K]["Type"] }
export type TaskInput<T extends TaskTool> = TaskInputs[T]

const isTaskTool = (name: string): name is TaskTool => Object.hasOwn(TASK_INPUTS, name)

type Keep = <A>(list: ReadonlyArray<A>) => A[]

/** How each task write's input keeps only some of its rows. */
type Keepers = { readonly [K in TaskTool]: (input: TaskInputs[K], keep: Keep) => TaskInputs[K] }
const KEEPERS: Keepers = {
  task_create: (input, keep) => ({ ...input, items: keep(input.items) }),
  task_update: (input, keep) => ({ ...input, items: keep(input.items) }),
  task_comment: (input) => input,
  task_archive: (input, keep) => ({ ...input, keys: keep(input.keys) }),
}

/** The input with only the rows left checked on the card. */
export const keptInput = <T extends TaskTool>(tool: T, input: TaskInput<T>, kept: ReadonlyArray<number>): TaskInput<T> =>
  KEEPERS[tool](input, (list) => list.filter((_, i) => kept.includes(i)))

type Row = BoardApproval["rows"][number]
type Change = Row["changes"][number]

export interface Preview {
  readonly title: string
  readonly verb: string
  readonly rows: ReadonlyArray<Row>
  /** A write that isn't a task's: one row, nothing to uncheck. */
  readonly plain?: true
  /** The call as the card shows it with only the rows `kept`: what the write runs. */
  readonly keep: (kept: ReadonlyArray<number>) => object
}

type TaskPreview<T extends TaskTool> = Omit<Preview, "keep" | "plain"> & { readonly input: TaskInput<T> }

/** The first line of `text`, cut short: a comment's or a description's row. */
const firstLine = (text: string) => cut(text.trim().split("\n")[0]!.trim(), 120)

const change = (field: string, from: string | null, to: string | null): Change => ({ field, from, to })

/** A comment or a new description: its first line, and the whole text with every link in it, so none can hide. */
const text = (field: string, from: string | null, body: string): Change => ({ ...change(field, from, firstLine(body)), body, links: linksIn(body) })

const refuse = (message: string) => Effect.fail(new ToolProblem({ message }))

/** Why the board would refuse this milestone or parent for a task of `projectKey`, or null. */
const refusal = (task: { readonly key: string | null; readonly id: string | null }, projectKey: string, milestone: Milestone | null | undefined, parent: Task | null | undefined) => {
  if (milestone?.state === "closed") return `${closedMilestoneReason(milestone.name)}.`
  if (!parent) return null
  if (parent.id === task.id) return `${task.key} can't be its own parent.`
  const parentProject = parseTaskKey(parent.key)?.projectKey
  return parentProject === projectKey ? null : `${parent.key} is in ${parentProject}; a parent must be in ${projectKey}, the task's own project.`
}

type PreviewDeps = { readonly board: BoardState; readonly scope: ChatScope; readonly limits?: Limits }

/** Each task write's card. Keyed by tool, so the input's type follows the tool (TaskInputs). */
type Previews = { readonly [K in TaskTool]: (input: TaskInputs[K], deps: PreviewDeps) => Effect.Effect<TaskPreview<K>, unknown, TaskActions> }

const PREVIEWS: Previews = {
  task_create: (input, deps) =>
    Effect.gen(function* () {
      const actions = yield* TaskActions
      const { project, items } = input
      const plan = yield* actions.prepareCreate({ project: yield* projectRef(deps.board, deps.scope, project), items }, deps.limits)
      const key = plan.context.project.key
      for (const p of plan.items) {
        const why = refusal({ key: null, id: null }, key, p.milestone, p.parent)
        if (why !== null) return yield* refuse(why)
      }
      const column = defaultStatus(plan.context.statuses)?.name ?? null
      return {
        title: `Create ${plural(items.length, "task")} in ${key}`,
        verb: "Create",
        // The project the card names, so the write can't land in another one.
        input: { ...input, project: key },
        rows: plan.items.map((p, index) => ({
          index,
          key: null,
          title: p.item.title,
          changes: [
            change("column", null, p.status?.name ?? column),
            ...(p.labels.length ? [change("labels", null, p.labels.map((l) => l.name).join(", "))] : []),
            ...(p.milestone ? [change("milestone", null, p.milestone.name)] : []),
            ...(p.priority === undefined ? [] : [change("priority", null, PRIORITY_LABELS[p.priority])]),
            ...(p.item.dueDate === undefined ? [] : [change("due date", null, p.item.dueDate)]),
            ...(p.parent ? [change("parent", null, p.parent.key)] : []),
            ...(p.item.description === undefined ? [] : [text("description", null, p.item.description)]),
          ],
        })),
      }
    }),
  task_update: (input, deps) =>
    Effect.gen(function* () {
      const actions = yield* TaskActions
      const plan = yield* actions.prepareChange(input.items.map(({ version: _, ...item }) => item), deps.limits)
      const kept: Array<{ readonly p: (typeof plan.items)[number]; readonly item: TaskInput<"task_update">["items"][number] }> = []
      const unchanged: string[] = []
      for (const [i, p] of plan.items.entries()) {
        const { task, project } = p.detail
        const both = p.add.find((l) => p.remove.some((r) => r.id === l.id))
        if (both) return yield* refuse(`${task.key}: "${both.name}" is in both addLabels and removeLabels; keep it in one.`)
        const why = refusal(task, project.key, p.milestone, p.parent)
        if (why !== null) return yield* refuse(why)
        // A label it already has, or one it doesn't have to remove, changes nothing.
        const adds = p.add.map((l) => !task.labelIds.includes(l.id))
        const removes = p.remove.map((l) => task.labelIds.includes(l.id))
        // The plan has an item for each input item, in order: this is p.item with the input's own types.
        const { addLabels, removeLabels, version: _, ...rest } = input.items[i]!
        const item = {
          ...rest,
          ...(addLabels?.some((_, j) => adds[j]) ? { addLabels: addLabels.filter((_, j) => adds[j]) } : {}),
          ...(removeLabels?.some((_, j) => removes[j]) ? { removeLabels: removeLabels.filter((_, j) => removes[j]) } : {}),
        }
        // The version the card shows, whatever the call said: the write is refused if the task changed since.
        if (Object.keys(item).length === 1) unchanged.push(task.key)
        else kept.push({ p: { ...p, add: p.add.filter((_, j) => adds[j]), remove: p.remove.filter((_, j) => removes[j]) }, item: { ...item, version: task.version } })
      }
      if (kept.length === 0) return yield* refuse(`${andList(unchanged)} already ${unchanged.length === 1 ? "has" : "have"} those labels; nothing to change.`)
      const rows = kept.map(({ p }, index): Row => {
        const { task, statuses, labels, milestones } = p.detail
        const has = (labelIds: ReadonlyArray<string>) => labels.filter((l) => labelIds.includes(l.id)).map((l) => l.name).join(", ") || null
        const after = [...task.labelIds.filter((id) => !p.remove.some((l) => l.id === id)), ...p.add.map((l) => l.id)]
        const parentKey = task.parentId === null ? null : deps.board.tasks[task.parentId]?.key ?? "another task"
        return {
          index,
          key: task.key,
          title: task.title,
          changes: [
            ...(p.item.title === undefined ? [] : [change("title", task.title, p.item.title)]),
            ...(p.status ? [change("column", nameOf(statuses, task.statusId, null), p.status.name)] : []),
            ...(p.add.length || p.remove.length ? [change("labels", has(task.labelIds), has([...new Set(after)]))] : []),
            ...(p.milestone === undefined ? [] : [change("milestone", nameOf(milestones, task.milestoneId, null), p.milestone?.name ?? null)]),
            ...(p.priority === undefined ? [] : [change("priority", PRIORITY_LABELS[task.priority], PRIORITY_LABELS[p.priority])]),
            ...(p.item.dueDate === undefined ? [] : [change("due date", task.dueDate, p.item.dueDate)]),
            ...(p.parent === undefined ? [] : [change("parent", parentKey, p.parent?.key ?? null)]),
            ...(p.before ? [change("place", null, `above ${p.before.key}`)] : []),
            ...(p.after ? [change("place", null, `below ${p.after.key}`)] : []),
            ...(p.item.description === undefined ? [] : [text("description", cut(task.description, 300) || null, p.item.description)]),
          ],
        }
      })
      const trimmed = { items: kept.map((k) => k.item) }
      // "Move": every row only changes its column, to the same one.
      const to = rows.every((r) => r.changes.length === 1 && r.changes[0]!.field === "column") && new Set(rows.map((r) => r.changes[0]!.to)).size === 1
        ? rows[0]!.changes[0]!.to
        : null
      const what = rows.length === 1 ? rows[0]!.key! : plural(rows.length, "task")
      return to === null
        ? { title: `Change ${what}`, verb: "Change", rows, input: trimmed }
        : { title: `Move ${what} to ${to}`, verb: "Move", rows, input: trimmed }
    }),
  task_comment: (input) =>
    Effect.gen(function* () {
      const actions = yield* TaskActions
      const { key, body = "", files = [] } = input
      const { task } = (yield* actions.get(key)).detail
      const names = files.map((f) => f.name ?? f.path ?? "a file")
      return {
        title: `Comment on ${task.key}`,
        verb: "Comment on",
        input,
        rows: [{
          index: 0,
          key: task.key,
          title: task.title,
          changes: [...(body.trim() ? [text("comment", null, body)] : []), ...(names.length ? [change("files", null, names.join(", "))] : [])],
        }],
      }
    }),
  task_archive: (input, deps) =>
    Effect.gen(function* () {
      const actions = yield* TaskActions
      const found = yield* actions.prepareArchive(input.keys, deps.limits)
      return {
        title: `Archive ${found.length === 1 ? found[0]!.key : plural(found.length, "task")}`,
        verb: "Archive",
        input,
        rows: found.map((t, index) => ({ index, key: t.key, title: t.title, changes: [] })),
      }
    }),
}

/** Each task write's input decoder, keyed by tool like PREVIEWS. */
type Decoders = { readonly [K in TaskTool]: (input: unknown) => Effect.Effect<TaskInputs[K], Schema.SchemaError> }
const DECODERS: Decoders = {
  task_create: (input) => decodeInput(TASK_INPUTS.task_create, input),
  task_update: (input) => decodeInput(TASK_INPUTS.task_update, input),
  task_comment: (input) => decodeInput(TASK_INPUTS.task_comment, input),
  task_archive: (input) => decodeInput(TASK_INPUTS.task_archive, input),
}

const taskPreview = <T extends TaskTool>(tool: T, input: unknown, deps: PreviewDeps): Effect.Effect<Preview, unknown, TaskActions> =>
  DECODERS[tool](input).pipe(
    Effect.flatMap((decoded) => PREVIEWS[tool](decoded, deps)),
    Effect.map(({ input: shown, ...card }) => ({ ...card, keep: (kept) => keptInput(tool, shown, kept) })),
  )

/** A field's line on a plain card: text with a line break or a link shows whole, with its links; the rest on one line. */
const fieldChange = (field: string, value: unknown): Change => {
  if (typeof value !== "string") return change(field, null, oneLine(JSON.stringify(value) ?? "", 120))
  return value.includes("\n") || linksIn(value).length > 0 ? text(field, null, value) : change(field, null, oneLine(value, 120))
}

/** "milestone_save" as a card's title: "Milestone save". */
const actionOf = (tool: string) => tool.charAt(0).toUpperCase() + tool.slice(1).replaceAll("_", " ")

/**
 * A write's card, from its input (checked against the tool already): a task write's reads the board; any other's is
 * plain, the action and a line per field, approved as sent.
 */
export const previewOf = (tool: CelloTool, input: unknown, deps: PreviewDeps): Effect.Effect<Preview, unknown, TaskActions> => {
  if (isTaskTool(tool.name)) return taskPreview(tool.name, input, deps)
  const shown = typeof input === "object" && input !== null ? input : {}
  return Effect.succeed({
    title: actionOf(tool.name),
    verb: "Approve",
    plain: true,
    rows: [{ index: 0, key: null, title: actionOf(tool.name), changes: Object.entries(shown).map(([field, value]) => fieldChange(field, value)) }],
    keep: () => shown,
  })
}
