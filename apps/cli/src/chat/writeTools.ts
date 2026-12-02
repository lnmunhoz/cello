// Cello chat's write tools (CEL-153). Each call reaches its handler only after a card was approved (ChatAgent's
// canUseTool), and the handler runs only the input that was approved, under command ids from its tool call, with
// the versions the card showed: an SDK replay of the call writes nothing twice, and a change someone made since is
// refused.
import type { CelloClient } from "@cello/client/client"
import type { ItemResult } from "@cello/domain/chat"
import { nameOf, PRIORITY_LABELS, sameName } from "@cello/domain/names"
import { plural } from "@cello/domain/words"
import { celloTaskLink } from "@cello/release/celloLink"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { z } from "zod"
import { type Changed, type ChangeItem, commandIds, type Failure, type Limits, TaskActions } from "@cello/client/TaskActions"
import { type Approval, NOT_APPROVED, type WriteTool } from "./policy.ts"
import { type ChatTool, PRIORITIES, projectRef, type ToolDeps, toolErrorText, toolSignalOf, toolUseIdOf, type WriteResult } from "./tools.ts"

/** What the write tools need besides the reads': the approval their call was given, claimed once. */
export interface WriteDeps extends ToolDeps {
  readonly claim: (tool: WriteTool, toolUseId: string | null, input: unknown) => Approval | null
}

const key = z.string().min(1).max(30).describe("A task key, e.g. CEL-12.")
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD.")
const names = z.array(z.string().min(1).max(100)).max(20)

/** The write tools' input shapes: the handlers' and the preview's (canUseTool checks a call against them). */
export const WRITE_SHAPES = {
  task_create: {
    project: z.string().optional().describe("A project key, in any case. Left out: the current project."),
    items: z.array(z.object({
      title: z.string().min(1).max(200),
      description: z.string().max(20_000).optional(),
      column: z.string().optional().describe("Left out: Backlog."),
      priority: z.enum(PRIORITIES).optional(),
      labels: names.optional(),
      milestone: z.string().optional().describe('A milestone name, or "none".'),
      parent: key.optional().describe("The parent task's key."),
      dueDate: day.optional(),
    })).min(1).max(25),
  },
  task_change: {
    items: z.array(z.object({
      key,
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(20_000).optional().describe("Replaces the whole description."),
      priority: z.enum(PRIORITIES).optional(),
      dueDate: day.nullable().optional().describe("null removes it."),
      parent: key.nullable().optional().describe("null takes it out of its parent."),
      addLabels: names.optional(),
      removeLabels: names.optional(),
      milestone: z.string().optional().describe('A milestone name, or "none" to take it out of its milestone.'),
      column: z.string().optional(),
      before: key.optional().describe("Place it just above this task."),
      after: key.optional().describe("Place it just below this task."),
    }).refine((item) => Object.keys(item).length > 1, { message: "Each item changes something besides its key." })).min(1).max(25),
  },
  task_comment: { key, body: z.string().min(1).max(8_000) },
  task_archive: { keys: z.array(key).min(1).max(25) },
} as const

const WRITE_SCHEMAS = {
  task_create: z.object(WRITE_SHAPES.task_create),
  task_change: z.object(WRITE_SHAPES.task_change),
  task_comment: z.object(WRITE_SHAPES.task_comment),
  task_archive: z.object(WRITE_SHAPES.task_archive),
}

/**
 * Each write tool's input. Code generic over the tool looks its input up in records keyed by tool (TS #47109), so
 * the input's type follows the tool without a cast.
 */
type WriteInputs = { [K in WriteTool]: z.infer<(typeof WRITE_SCHEMAS)[K]> }
export type WriteInput<T extends WriteTool> = WriteInputs[T]

type WriteSchemas = { readonly [K in WriteTool]: z.ZodType<WriteInputs[K]> }
const schemaOf: WriteSchemas = WRITE_SCHEMAS

/** A call's input as the tool reads it, or the sentence for one that doesn't fit. */
export const parseWriteInput = <T extends WriteTool>(tool: T, input: unknown): { readonly input: WriteInput<T> } | { readonly problem: string } => {
  const parsed = schemaOf[tool].safeParse(input)
  return parsed.success
    ? { input: parsed.data }
    : { problem: `The ${tool} call doesn't fit its schema: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}.` }
}

type Keep = <A>(list: ReadonlyArray<A>) => A[]

/** How each tool's input keeps only some of its rows. */
type Keepers = { readonly [K in WriteTool]: (input: WriteInputs[K], keep: Keep) => WriteInputs[K] }
const KEEPERS: Keepers = {
  task_create: (input, keep) => ({ ...input, items: keep(input.items) }),
  task_change: (input, keep) => ({ ...input, items: keep(input.items) }),
  task_comment: (input) => input,
  task_archive: (input, keep) => ({ ...input, keys: keep(input.keys) }),
}

/** The input with only the rows left checked on the card. */
export const keptInput = <T extends WriteTool>(tool: T, input: WriteInput<T>, kept: ReadonlyArray<number>): WriteInput<T> =>
  KEEPERS[tool](input, (list) => list.filter((_, i) => kept.includes(i)))

/** Chat's limits: an answer to each RPC within 10 s, no new RPC after 90 s, both under the SDK's 120 s per call. */
export const limitsFor = (signal: AbortSignal | undefined): Limits => ({ rpc: "10 seconds", total: "90 seconds", ...(signal ? { signal } : {}) })

/** Why the item that stopped a batch failed, in a sentence that says what to do next. A new task's label is its title. */
export const failureText = (label: string, failure: Failure, partly: boolean): string => {
  const { error } = failure
  if (error._tag === "OutcomeUnknown") {
    return failure.rpc === "create"
      ? `"${label}" may or may not have been created. Search for it before trying again.`
      : `${label} may or may not have changed. Read it with task_get before trying again.`
  }
  const key = label
  const why = error._tag === "VersionConflict" ? `${key} was changed by ${error.changedBy} since you read it; read it again.` : `${key}: ${toolErrorText(error)}`
  return partly ? `${why} Part of its change went in; read it with task_get.` : why
}

const UNCHECKED_NOTE = "Lucas unchecked these on the card, so they weren't changed. Don't retry them unless he asks."

/** A write row's line: the one item done, all moved to one column, or how many of how many. */
export const writeRowSummary = (tool: string, items: ItemResult): string => {
  const total = items.done.length + (items.failed ? 1 : 0) + items.notRun.length
  if (items.failed === null && items.notRun.length === 0 && items.done.length === 1) return items.done[0]!.summary
  const to = items.done[0]?.movedTo
  if (items.done.length === total && to !== undefined && items.done.every((d) => d.movedTo === to)) return `Moved ${plural(total, "task")} to ${to}`
  const past = { task_create: "Created", task_change: "Changed", task_archive: "Archived", task_comment: "Commented on" }[tool] ?? "Did"
  return items.done.length === total ? `${past} ${plural(total, "task")}` : `${items.done.length} of ${plural(total, "task")} done`
}

/** One line for a changed task: "Moved CEL-12 to In Progress" (with `movedTo`), or "Changed CEL-12: renamed, labelled ui". */
const changeSummary = (item: ChangeItem, changed: Changed): { readonly summary: string; readonly movedTo?: string } => {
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
 * (some of its RPCs committed) reports that item as failed, so it isn't read as never run.
 */
export const batchResult = (
  labels: ReadonlyArray<string>,
  done: ReadonlyArray<Done>,
  outcome: { readonly used: ReadonlyArray<string>; readonly committed: ReadonlyArray<string>; readonly failed: Failure | null },
  baseId: string,
  link: (key: string) => string,
): WriteResult => {
  const { failed } = outcome
  const wrote = (item: number) => outcome.committed.some((c) => c.startsWith(`${baseId}:${item}:`))
  const stopped = failed === null && wrote(done.length) ? labels[done.length] : undefined
  const failedItem: ItemResult["failed"] = failed !== null
    ? { key: labels[failed.item]!, message: failureText(labels[failed.item]!, failed, wrote(failed.item)) }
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

export const writeTools = (deps: WriteDeps): ReadonlyArray<ChatTool> => {
  const define = <T extends WriteTool>(
    name: T,
    description: string,
    run: (input: WriteInput<T>, approval: Approval, limits: Limits) => Effect.Effect<WriteResult, unknown, CelloClient | TaskActions>,
  ): ChatTool => ({
    name,
    description,
    shape: WRITE_SHAPES[name],
    handler: async (args, extra) => {
      const id = toolUseIdOf(extra)
      const approval = deps.claim(name, id, args)
      // An approved call's args are the input its card parsed, so they parse here too.
      const parsed = parseWriteInput(name, args)
      if (approval === null || "problem" in parsed) {
        deps.finished(id, NOT_APPROVED)
        return { isError: true, content: [{ type: "text", text: NOT_APPROVED }] }
      }
      // The SDK's signal for this call, and the turn's: Stop ends the write even if the SDK leaves the handler running.
      const signals = [toolSignalOf(extra), approval.signal].filter((s) => s !== undefined)
      const exit = await deps.run(Effect.exit(Effect.suspend(() => run(parsed.input, approval, limitsFor(signals.length ? AbortSignal.any(signals) : undefined)))))
      if (Exit.isSuccess(exit)) {
        const result = exit.value
        deps.finished(id, writeRowSummary(name, result.items), result)
        // Rows Lucas unchecked never reached the handler: without this the model reads them as missed and retries.
        const told = approval.unchecked.length === 0 ? result.items : { ...result.items, unchecked: approval.unchecked, note: UNCHECKED_NOTE }
        return { ...(result.ok ? {} : { isError: true }), content: [{ type: "text", text: JSON.stringify(told) }] }
      }
      const message = toolErrorText(Cause.squash(exit.cause))
      deps.finished(id, message)
      return { isError: true, content: [{ type: "text", text: message }] }
    },
  })

  const link = (key: string) => celloTaskLink(key, deps.flavor)

  return [
    define(
      "task_create",
      "Create tasks in one project: every task of one request in one call. Each new task goes to Backlog unless a column is named.",
      Effect.fn("tools.task_create")(function* (input, approval, limits) {
        const project = yield* projectRef(deps.board(), deps.scope(), input.project)
        const outcome = yield* (yield* TaskActions).create(commandIds.fromBase(approval.baseId), { project, items: input.items, limits })
        const done = outcome.result.map(({ result: t }) => ({ key: t.key, title: t.title, summary: `Created ${t.key} in ${nameOf(outcome.context.statuses, t.statusId)}` }))
        return batchResult(input.items.map((i) => i.title), done, outcome, approval.baseId, link)
      }),
    ),
    define(
      "task_change",
      "Change tasks: title, description, priority, due date, parent, labels, milestone, column or place. Put every task of one request in one call, one item per task.",
      Effect.fn("tools.task_change")(function* (input, approval, limits) {
        const outcome = yield* (yield* TaskActions).change(commandIds.fromBase(approval.baseId), { items: input.items, expect: approval.versions, limits })
        const done = outcome.result.map((changed, i) => ({ key: changed.detail.task.key, title: changed.detail.task.title, ...changeSummary(input.items[i]!, changed) }))
        return batchResult(input.items.map((i) => i.key.toUpperCase()), done, outcome, approval.baseId, link)
      }),
    ),
    define(
      "task_comment",
      "Add a comment to a task. Prefer this to rewriting a description, unless asked to rewrite it.",
      Effect.fn("tools.task_comment")(function* (input, approval, limits) {
        const outcome = yield* (yield* TaskActions).comment(commandIds.fromBase(approval.baseId), { key: input.key, body: input.body, limits })
        // The task as read before the write: a read after it could fail and hide a comment that went in.
        const { task } = outcome
        const done = outcome.result === null ? [] : [{ key: task.key, title: task.title, summary: `Commented on ${task.key}` }]
        return batchResult([task.key], done, outcome, approval.baseId, link)
      }),
    ),
    define(
      "task_archive",
      "Archive tasks: they leave the board and lists, and can be brought back from the board.",
      Effect.fn("tools.task_archive")(function* (input, approval, limits) {
        const outcome = yield* (yield* TaskActions).archive(commandIds.fromBase(approval.baseId), { keys: input.keys, limits })
        const done = outcome.result.map(({ result: t }) => ({ key: t.key, title: t.title, summary: `Archived ${t.key}` }))
        return batchResult(input.keys.map((k) => k.toUpperCase()), done, outcome, approval.baseId, link)
      }),
    ),
  ]
}
