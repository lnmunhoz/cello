// A write call's card (CEL-153), from the board as it is now: each task read for its version and its fields, each
// name resolved. Nothing is written. A name that matches nothing, or a key that isn't there, fails here, and the
// call is refused with that sentence instead of a card.
import type { ApprovalRequested } from "@cello/domain/chat"
import { PRIORITY_LABELS } from "@cello/domain/names"
import { defaultStatus } from "@cello/domain/status"
import type { BoardState } from "@cello/client/sync/applyEvents"
import * as Effect from "effect/Effect"
import { TaskActions } from "../actions/TaskActions.ts"
import type { ChatScope } from "./boardContext.ts"
import type { WriteTool } from "./policy.ts"
import { projectRef } from "./tools.ts"
import type { WriteInput } from "./writeTools.ts"

type Row = ApprovalRequested["rows"][number]
type Change = Row["changes"][number]

export interface Preview {
  readonly title: string
  readonly verb: string
  readonly rows: ReadonlyArray<Row>
  /** The version of each task the card shows, by key: the writes pass them, so a change since is refused. */
  readonly versions: Readonly<Record<string, number>>
}

/** The first line of `text`, cut short: a comment's or a description's row. */
const firstLine = (text: string) => {
  const line = text.trim().split("\n")[0]!.trim()
  return line.length > 120 ? `${line.slice(0, 120)}…` : line
}

const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`
const change = (field: string, from: string | null, to: string | null): Change => ({ field, from, to })

export const previewOf = <T extends WriteTool>(
  tool: T,
  input: WriteInput<T>,
  deps: { readonly board: BoardState; readonly scope: ChatScope },
): Effect.Effect<Preview, unknown, TaskActions> =>
  Effect.gen(function* () {
    const actions = yield* TaskActions
    switch (tool) {
      case "task_create": {
        const { project, items } = input as WriteInput<"task_create">
        const plan = yield* actions.prepareCreate({ project: yield* projectRef(deps.board, deps.scope, project), items })
        const key = plan.context.project.key
        const column = defaultStatus(plan.context.statuses)?.name ?? null
        return {
          title: `Create ${tasks(items.length)} in ${key}`,
          verb: "Create",
          versions: {},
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
              ...(p.item.description === undefined ? [] : [change("description", null, firstLine(p.item.description))]),
            ],
          })),
        }
      }
      case "task_change": {
        const plan = yield* actions.prepareChange((input as WriteInput<"task_change">).items)
        const rows = plan.items.map((p, index): Row => {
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
              ...(p.status ? [change("column", statuses.find((s) => s.id === task.statusId)?.name ?? null, p.status.name)] : []),
              ...(p.add.length || p.remove.length ? [change("labels", has(task.labelIds), has([...new Set(after)]))] : []),
              ...(p.milestone === undefined ? [] : [change("milestone", milestones.find((m) => m.id === task.milestoneId)?.name ?? null, p.milestone?.name ?? null)]),
              ...(p.priority === undefined ? [] : [change("priority", PRIORITY_LABELS[task.priority], PRIORITY_LABELS[p.priority])]),
              ...(p.item.dueDate === undefined ? [] : [change("due date", task.dueDate, p.item.dueDate)]),
              ...(p.parent === undefined ? [] : [change("parent", parentKey, p.parent?.key ?? null)]),
              ...(p.before ? [change("place", null, `above ${p.before.key}`)] : []),
              ...(p.after ? [change("place", null, `below ${p.after.key}`)] : []),
              ...(p.item.description === undefined ? [] : [change("description", null, firstLine(p.item.description))]),
            ],
          }
        })
        const versions = Object.fromEntries(plan.items.map((p) => [p.detail.task.key, p.detail.task.version]))
        // "Move": every row only changes its column, to the same one.
        const to = rows.every((r) => r.changes.length === 1 && r.changes[0]!.field === "column") && new Set(rows.map((r) => r.changes[0]!.to)).size === 1
          ? rows[0]!.changes[0]!.to
          : null
        const what = rows.length === 1 ? rows[0]!.key! : tasks(rows.length)
        return to === null
          ? { title: `Change ${what}`, verb: "Change", rows, versions }
          : { title: `Move ${what} to ${to}`, verb: "Move", rows, versions }
      }
      case "task_comment": {
        const { key, body } = input as WriteInput<"task_comment">
        const { task } = (yield* actions.get(key)).detail
        return {
          title: `Comment on ${task.key}`,
          verb: "Comment on",
          versions: { [task.key]: task.version },
          rows: [{ index: 0, key: task.key, title: task.title, changes: [change("comment", null, firstLine(body))] }],
        }
      }
      case "task_archive": {
        const { keys } = input as WriteInput<"task_archive">
        const found = yield* Effect.forEach(keys, (k) => Effect.map(actions.get(k), (r) => r.detail.task))
        return {
          title: `Archive ${found.length === 1 ? found[0]!.key : tasks(found.length)}`,
          verb: "Archive",
          versions: Object.fromEntries(found.map((t) => [t.key, t.version])),
          rows: found.map((t, index) => ({ index, key: t.key, title: t.title, changes: [] })),
        }
      }
    }
    return yield* Effect.die(new Error(`no preview for ${tool}`))
  })
