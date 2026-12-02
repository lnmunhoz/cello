// How a batch of task writes reports back (CEL-153, shared with the MCP tools in CEL-239): the items done in order, the
// one that stopped it and the ones never tried, each in a sentence that says what to do next.
import type { ItemResult } from "@cello/domain/chat"
import { nameOf, PRIORITY_LABELS, sameName } from "@cello/domain/names"
import type { Changed, ChangeItem, Failure } from "./TaskActions.ts"

/** What a batch did: the items, and the command ids it sent and committed. */
export interface BatchResult {
  readonly ok: boolean
  readonly items: ItemResult
  readonly commandIds: ReadonlyArray<string>
  readonly committed: ReadonlyArray<string>
}

/** Why the item that stopped a batch failed, with the caller's words for the board's error. A new task's label is its title. */
export const failureText = (label: string, failure: Failure, partly: boolean, errorText: (error: unknown) => string): string => {
  const { error } = failure
  if (error._tag === "OutcomeUnknown") {
    return failure.rpc === "create"
      ? `"${label}" may or may not have been created. Search for it before trying again.`
      : `${label} may or may not have changed. Read it with task_get before trying again.`
  }
  const why = error._tag === "VersionConflict" ? `${label} was changed by ${error.changedBy} since you read it; read it again.` : `${label}: ${errorText(error)}`
  return partly ? `${why} Part of its change went in; read it with task_get.` : why
}

/** One line for a changed task: "Moved CEL-12 to In Progress" (with `movedTo`), or "Changed CEL-12: renamed, labelled ui". */
export const changeSummary = (item: ChangeItem, changed: Changed): { readonly summary: string; readonly movedTo?: string } => {
  const { detail } = changed
  const label = (name: string) => detail.labels.find((l) => sameName(l.name, name))?.name ?? name
  const column = changed.moved && item.column !== undefined ? nameOf(detail.statuses, changed.moved.result.statusId, item.column) : undefined
  const parts = [
    ...(item.title === undefined ? [] : ["renamed"]),
    ...(item.description === undefined ? [] : ["description rewritten"]),
    ...(changed.update && item.priority !== undefined ? [`priority ${PRIORITY_LABELS[changed.update.result.priority].toLowerCase()}`] : []),
    ...(item.dueDate === undefined ? [] : [item.dueDate === null ? "no due date" : `due ${item.dueDate}`]),
    ...(item.parent === undefined ? [] : [item.parent === null ? "no parent" : `under ${item.parent.toUpperCase()}`]),
    ...(item.addLabels?.length ? [`labelled ${item.addLabels.map(label).join(", ")}`] : []),
    ...(item.removeLabels?.length ? [`unlabelled ${item.removeLabels.map(label).join(", ")}`] : []),
    ...(changed.milestone
      ? [changed.milestone.result.milestoneId === null ? "out of its milestone" : `in ${nameOf(detail.milestones, changed.milestone.result.milestoneId, "its milestone")}`]
      : []),
    ...(changed.moved ? [column === undefined ? "reordered" : `moved to ${column}`] : []),
  ]
  const key = detail.task.key
  return parts.length === 1 && column !== undefined ? { summary: `Moved ${key} to ${column}`, movedTo: column } : { summary: `Changed ${key}: ${parts.join(", ")}` }
}

type Done = { readonly key: string; readonly title: string; readonly summary: string; readonly movedTo?: string }

/**
 * A batch's items: done in order, the one that stopped it, the ones never tried. A stop part-way through an item
 * (some of its RPCs committed) reports that item as failed, so it isn't read as never run. Needs ids made with
 * `commandIds.fromBase(baseId)`.
 */
export const batchResult = (
  labels: ReadonlyArray<string>,
  done: ReadonlyArray<Done>,
  outcome: { readonly used: ReadonlyArray<string>; readonly committed: ReadonlyArray<string>; readonly failed: Failure | null },
  baseId: string,
  link: (key: string) => string,
  errorText: (error: unknown) => string,
): BatchResult => {
  const { failed } = outcome
  const wrote = (item: number) => outcome.committed.some((c) => c.startsWith(`${baseId}:${item}:`))
  const stopped = failed === null && wrote(done.length) ? labels[done.length] : undefined
  const failedItem: ItemResult["failed"] = failed !== null
    ? { key: labels[failed.item]!, message: failureText(labels[failed.item]!, failed, wrote(failed.item), errorText) }
    : stopped === undefined
    ? null
    : { key: stopped, message: `${stopped} stopped part-way; read it with task_get.` }
  const items: ItemResult = {
    done: done.map((d) => ({ ...d, link: link(d.key) })),
    failed: failedItem,
    notRun: labels.slice(failedItem === null ? done.length : done.length + 1),
  }
  return { ok: items.failed === null && items.notRun.length === 0, items, commandIds: outcome.used, committed: outcome.committed }
}

/** A batch as text: a line per item done, then the failure and what never ran. */
export const itemResultText = (items: ItemResult): string =>
  [
    ...items.done.map((d) => d.summary),
    ...(items.failed ? [`Failed: ${items.failed.message}`] : []),
    ...(items.notRun.length ? [`Not run: ${items.notRun.join(", ")}`] : []),
  ].join("\n")
