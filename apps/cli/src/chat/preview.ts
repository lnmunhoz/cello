// A write call's card (CEL-153), from the board as it is now: each task read for its version and its fields, each
// name resolved. Nothing is written. A name that matches nothing, a key that isn't there, or a change the board
// would refuse fails here, and the call is refused with that sentence instead of a card. The preview also gives the
// input the card stands for: a label the task already has is dropped, and a create names the project it showed.
import type { ApprovalRequested } from "@cello/domain/chat"
import { closedMilestoneReason } from "@cello/domain/milestone"
import { nameOf, PRIORITY_LABELS } from "@cello/domain/names"
import { defaultStatus } from "@cello/domain/status"
import { parseTaskKey } from "@cello/domain/taskKey"
import { andList, plural } from "@cello/domain/words"
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Milestone, Task } from "@cello/contract/entities"
import { linksIn } from "@cello/text/linkify"
import * as Effect from "effect/Effect"
import { type Limits, TaskActions } from "../actions/TaskActions.ts"
import type { ChatScope } from "./boardContext.ts"
import type { WriteTool } from "./policy.ts"
import { cut, projectRef, ToolProblem } from "./tools.ts"
import type { WriteInput } from "./writeTools.ts"

type Row = ApprovalRequested["rows"][number]
type Change = Row["changes"][number]

export interface Preview<T extends WriteTool = WriteTool> {
  readonly title: string
  readonly verb: string
  readonly rows: ReadonlyArray<Row>
  /** The version of each task the card shows, by key: the writes pass them, so a change since is refused. */
  readonly versions: Readonly<Record<string, number>>
  /** The call as the card shows it, one item per row. */
  readonly input: WriteInput<T>
}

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

/** Each write tool's card. Keyed by tool, so the input's type follows the tool (writeTools.ts, WriteInputs). */
type Previews = { readonly [K in WriteTool]: (input: WriteInput<K>, deps: PreviewDeps) => Effect.Effect<Preview<K>, unknown, TaskActions> }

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
        versions: {},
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
  task_change: (input, deps) =>
    Effect.gen(function* () {
      const actions = yield* TaskActions
      const plan = yield* actions.prepareChange(input.items, deps.limits)
      const kept: Array<{ readonly p: (typeof plan.items)[number]; readonly item: WriteInput<"task_change">["items"][number] }> = []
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
        const { addLabels, removeLabels, ...rest } = input.items[i]!
        const item = {
          ...rest,
          ...(addLabels?.some((_, j) => adds[j]) ? { addLabels: addLabels.filter((_, j) => adds[j]) } : {}),
          ...(removeLabels?.some((_, j) => removes[j]) ? { removeLabels: removeLabels.filter((_, j) => removes[j]) } : {}),
        }
        if (Object.keys(item).length === 1) unchanged.push(task.key)
        else kept.push({ p: { ...p, add: p.add.filter((_, j) => adds[j]), remove: p.remove.filter((_, j) => removes[j]) }, item })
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
      const versions = Object.fromEntries(kept.map(({ p }) => [p.detail.task.key, p.detail.task.version]))
      const trimmed = { items: kept.map((k) => k.item) }
      // "Move": every row only changes its column, to the same one.
      const to = rows.every((r) => r.changes.length === 1 && r.changes[0]!.field === "column") && new Set(rows.map((r) => r.changes[0]!.to)).size === 1
        ? rows[0]!.changes[0]!.to
        : null
      const what = rows.length === 1 ? rows[0]!.key! : plural(rows.length, "task")
      return to === null
        ? { title: `Change ${what}`, verb: "Change", rows, versions, input: trimmed }
        : { title: `Move ${what} to ${to}`, verb: "Move", rows, versions, input: trimmed }
    }),
  task_comment: (input) =>
    Effect.gen(function* () {
      const actions = yield* TaskActions
      const { key, body } = input
      const { task } = (yield* actions.get(key)).detail
      return {
        title: `Comment on ${task.key}`,
        verb: "Comment on",
        versions: { [task.key]: task.version },
        input,
        rows: [{ index: 0, key: task.key, title: task.title, changes: [text("comment", null, body)] }],
      }
    }),
  task_archive: (input, deps) =>
    Effect.gen(function* () {
      const actions = yield* TaskActions
      const found = yield* actions.prepareArchive(input.keys, deps.limits)
      return {
        title: `Archive ${found.length === 1 ? found[0]!.key : plural(found.length, "task")}`,
        verb: "Archive",
        versions: Object.fromEntries(found.map((t) => [t.key, t.version])),
        input,
        rows: found.map((t, index) => ({ index, key: t.key, title: t.title, changes: [] })),
      }
    }),
}

export const previewOf = <T extends WriteTool>(tool: T, input: WriteInput<T>, deps: PreviewDeps): Effect.Effect<Preview<T>, unknown, TaskActions> =>
  PREVIEWS[tool](input, deps)
