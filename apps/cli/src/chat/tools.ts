// Cello chat's tools (CEL-153): the in-process MCP server `cello` that the user's claude calls. The SDK's tool()
// takes zod shapes, so zod lives here and nowhere else; when the board serves /mcp, chat connects to it and these
// go. Each handler decodes (the SDK checks the shape), calls one TaskActions method or RPC and maps the result to
// what the model reads: keys and names, never ids. Errors come back as one sentence that says how to fix the call.
import { CelloClient } from "@cello/client/client"
import { describeError } from "@cello/client/commands/describeError"
import { activityRows } from "@cello/client/activity"
import type { BoardState } from "@cello/client/sync/applyEvents"
import { projectsOf } from "@cello/client/sync/selectors"
import type { Label, Milestone, ProjectRef, Status, Task } from "@cello/contract/entities"
import type { ItemResult } from "@cello/domain/chat"
import { findNamed, type NameProblem, PRIORITY_LABELS, sameName } from "@cello/domain/names"
import { celloTaskLink } from "@cello/release/celloLink"
import type { Flavor } from "@cello/release/flavor"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Predicate from "effect/Predicate"
import { z } from "zod"
import { type Changed, type ChangeItem, commandIds, type Failure, type Limits, type NamesNotFound, TaskActions } from "../actions/TaskActions.ts"
import type { ChatScope } from "./boardContext.ts"
import { type Approval, NOT_APPROVED, type WriteTool } from "./policy.ts"

/** One tool as the SDK's tool() takes it. */
export interface ChatTool {
  readonly name: string
  readonly description: string
  readonly shape: z.ZodRawShape
  readonly handler: (args: Record<string, unknown>, extra: unknown) => Promise<CallToolResult>
}

/** What the tools need from the agent. */
export interface ToolDeps {
  /** Runs a board call with the agent's client. */
  readonly run: <A>(effect: Effect.Effect<A, never, CelloClient | TaskActions>) => Promise<A>
  readonly board: () => BoardState
  readonly scope: () => ChatScope
  readonly flavor: Flavor
  /** The tool row's line for a call: what it found, or why it failed; a write's items too. */
  readonly finished: (toolUseId: string | null, summary: string, write?: WriteResult) => void
}

/** What a write tool did, for its row: the items, and the command ids it sent and committed. */
export interface WriteResult {
  readonly ok: boolean
  readonly items: ItemResult
  readonly commandIds: ReadonlyArray<string>
  readonly committed: ReadonlyArray<string>
}

/** What the write tools need besides the reads': the approval their call was given, claimed once. */
export interface WriteDeps extends ToolDeps {
  readonly claim: (tool: WriteTool, toolUseId: string | null, input: unknown) => Approval | null
}

/** A call the tool itself refuses, with the sentence that says how to fix it. */
export class ToolProblem extends Data.TaggedError("ToolProblem")<{ readonly message: string }> {}

/** Claude Code passes the tool call's id in `_meta` (measured on 2.1.274; undocumented, so null when missing). */
export const toolUseIdOf = (extra: unknown): string | null => {
  const id = (extra as { _meta?: Record<string, unknown> } | null)?._meta?.["claudecode/toolUseId"]
  return typeof id === "string" ? id : null
}

const KINDS: Record<NameProblem["kind"], readonly [string, string]> = {
  status: ["column", "Columns"],
  label: ["label", "Labels"],
  milestone: ["milestone", "Milestones"],
  priority: ["priority", "Priorities"],
  project: ["project", "Projects"],
  workspace: ["workspace", "Workspaces"],
}

/** `No label named "deck" in CEL (did you mean decks?). Labels: decks, server, ui.` */
export const problemText = (problem: NameProblem, projectKey: string | null): string => {
  const [one, many] = KINDS[problem.kind]
  const where = projectKey !== null && problem.kind !== "project" ? ` in ${projectKey}` : ""
  const close = problem.close.length ? ` (did you mean ${problem.close.join(" or ")}?)` : ""
  return `No ${one} named "${problem.name}"${where}${close}. ${many}: ${problem.names.join(", ") || "none"}.`
}

/** A project key from the call, else the panel's; checked against the board so a typo gets the real keys. */
export const projectRef = (board: BoardState, scope: ChatScope, wanted: string | undefined): Effect.Effect<ProjectRef, ToolProblem> => {
  const keys = projectsOf(board, scope.workspaceId).map((p) => ({ name: p.key }))
  const key = wanted ?? scope.projectKey
  if (key === null) {
    return Effect.fail(
      new ToolProblem({
        message: `No current project (all projects): pass one with project, or ask if ambiguous. Projects: ${keys.map((k) => k.name).join(", ")}.`,
      }),
    )
  }
  const match = findNamed("project", keys, key)
  return "found" in match ? Effect.succeed<ProjectRef>({ key: match.found.name }) : Effect.fail(new ToolProblem({ message: problemText(match.problem, null) }))
}

/** The sentence a failed call returns to the model. */
export const toolErrorText = (error: unknown): string => {
  if (Predicate.isTagged(error, "ToolProblem")) return (error as ToolProblem).message
  if (Predicate.isTagged(error, "NamesNotFound")) {
    return (error as NamesNotFound).problems.map((p) => problemText(p, p.projectKey)).join(" ")
  }
  if (Predicate.isTagged(error, "NotFound")) {
    const { entity, id } = error as unknown as { entity: string; id: string }
    return entity === "task" ? `No task ${id}. Find it with task_list or search.` : `No ${entity} "${id}".`
  }
  return describeError(error)
}

/** `text` cut to `max` characters, by code point so an emoji never splits in half. */
export const cut = (text: string, max: number) => {
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text
}

/** task_get's longest subtask and doc lists. */
const MAX_LISTED = 20

type Names = { readonly statuses: ReadonlyArray<Status>; readonly labels: ReadonlyArray<Label>; readonly milestones: ReadonlyArray<Milestone> }

const rowOf = (task: Task, names: Names, flavor: Flavor) => ({
  key: task.key,
  title: task.title,
  column: names.statuses.find((s) => s.id === task.statusId)?.name ?? "?",
  priority: PRIORITY_LABELS[task.priority].toLowerCase(),
  labels: task.labelIds.flatMap((id) => names.labels.find((l) => l.id === id)?.name ?? []),
  milestone: names.milestones.find((m) => m.id === task.milestoneId)?.name ?? null,
  link: celloTaskLink(task.key, flavor),
})

const PRIORITIES = ["urgent", "high", "medium", "low", "none"] as const

/** The row's line while a call runs, from its input. */
export const startSummary = (tool: string, input: Record<string, unknown>): string => {
  switch (tool) {
    case "task_list":
      return `Listing tasks${typeof input.column === "string" ? ` in ${input.column}` : ""}`
    case "task_get":
      return `Reading ${String(input.key)}`
    case "search":
      return `Searching "${String(input.query)}"`
    case "activity_list":
      return "Reading activity"
    case "doc_get":
      return `Reading ${String(input.slug)}`
    case "task_create":
      return `Creating ${count(input.items)}`
    case "task_change":
      return `Changing ${count(input.items)}`
    case "task_comment":
      return `Commenting on ${String(input.key)}`
    case "task_archive":
      return `Archiving ${count(input.keys)}`
  }
  return tool
}

const count = (list: unknown) => {
  const n = Array.isArray(list) ? list.length : 0
  return `${n} ${n === 1 ? "task" : "tasks"}`
}

export const readTools = (deps: ToolDeps): ReadonlyArray<ChatTool> => {
  const define = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    run: (args: z.infer<z.ZodObject<S>>) => Effect.Effect<{ readonly summary: string; readonly body: unknown }, unknown, CelloClient | TaskActions>,
  ): ChatTool => ({
    name,
    description,
    shape,
    handler: async (args, extra) => {
      const exit = await deps.run(Effect.exit(Effect.suspend(() => run(args as z.infer<z.ZodObject<S>>))))
      const id = toolUseIdOf(extra)
      if (Exit.isSuccess(exit)) {
        deps.finished(id, exit.value.summary)
        return { content: [{ type: "text", text: JSON.stringify(exit.value.body) }] }
      }
      const message = toolErrorText(Cause.squash(exit.cause))
      deps.finished(id, message)
      return { isError: true, content: [{ type: "text", text: message }] }
    },
  })

  const projectOf = (wanted: string | undefined) => Effect.suspend(() => projectRef(deps.board(), deps.scope(), wanted))

  const project = z.string().optional().describe("A project key, in any case. Left out: the current project.")

  /** A task key with the link that opens it, or null. */
  const withLink = (key: string | null) => (key === null ? null : { key, link: celloTaskLink(key, deps.flavor) })

  return [
    define(
      "task_list",
      "List a project's tasks, filtered by column, label, milestone or priority. Without a column: the tasks in not-started and active columns.",
      {
        project,
        column: z.string().optional().describe("A column name, e.g. In Progress."),
        label: z.string().optional(),
        milestone: z.string().optional().describe('A milestone name, or "none" for tasks without one.'),
        priority: z.enum(PRIORITIES).optional(),
        limit: z.number().int().min(1).max(50).optional().describe("Default 25."),
      },
      Effect.fn("tools.task_list")(function* (args) {
        const ref = yield* projectOf(args.project)
        const { list, tasks, total, truncated } = yield* (yield* TaskActions).list({
          project: ref,
          ...(args.column === undefined ? {} : { column: args.column }),
          ...(args.label === undefined ? {} : { label: args.label }),
          ...(args.milestone === undefined ? {} : { milestone: args.milestone }),
          ...(args.priority === undefined ? {} : { priority: args.priority }),
          limit: args.limit ?? 25,
        })
        return {
          summary: `Looked at ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} in ${list.project.key}`,
          body: { project: list.project.key, total, truncated, tasks: tasks.map((t) => rowOf(t, list, deps.flavor)) },
        }
      }),
    ),
    define(
      "task_get",
      "One task in full: its row, description, due date, parent, subtasks, newest comments and docs.",
      { key: z.string().describe("A task key, e.g. CEL-12.") },
      Effect.fn("tools.task_get")(function* (args) {
        const { detail, related } = yield* (yield* TaskActions).get(args.key.trim().toUpperCase(), { related: true })
        const { task } = detail
        const node = (id: string) => related?.nodes.find((n) => n.id === id)
        const subtasks = (related?.edges ?? []).filter((e) => e.kind === "subtask" && e.to === related?.root).flatMap((e) => {
          const n = node(e.from)
          return n?.key ? [{ key: n.key, title: n.title, column: n.status ?? "?", link: celloTaskLink(n.key, deps.flavor) }] : []
        })
        const parentKey = related?.edges.find((e) => e.kind === "subtask" && e.from === related.root)?.to
        const comments = detail.comments.filter((c) => c.deletedAt === null).slice(-10).reverse().map((c) => ({
          author: detail.actors.find((a) => a.id === c.actorId)?.name ?? "Someone",
          at: new Date(c.createdAt).toISOString(),
          body: cut(c.body, 1024),
        }))
        return {
          summary: `Read ${task.key}`,
          body: {
            ...rowOf(task, detail, deps.flavor),
            description: cut(task.description, 8192),
            dueDate: task.dueDate,
            parent: withLink(parentKey === undefined ? null : node(parentKey)?.key ?? null),
            subtasks: subtasks.slice(0, MAX_LISTED),
            moreSubtasks: Math.max(0, subtasks.length - MAX_LISTED),
            comments,
            docs: detail.documents.slice(0, MAX_LISTED).map((d) => ({ slug: d.slug, title: d.title })),
            moreDocs: Math.max(0, detail.documents.length - MAX_LISTED),
          },
        }
      }),
    ),
    define(
      "search",
      "Search tasks, comments and docs by words, or find what mentions a task key.",
      {
        query: z.string().min(1).max(200),
        project: z.string().optional().describe('A project key, or "all" for every project. Left out: the current project.'),
        limit: z.number().int().min(1).max(50).optional().describe("Default 10."),
      },
      Effect.fn("tools.search")(function* (args) {
        const scope = deps.scope()
        const where = args.project?.toLowerCase() === "all" || (args.project === undefined && scope.projectKey === null)
          ? { workspaceId: scope.workspaceId }
          : { project: yield* projectOf(args.project) }
        const limit = args.limit ?? 10
        const results = yield* (yield* CelloClient)["search.query"]({ query: args.query, ...where, kinds: ["task", "comment", "document"], limit })
        // `limit` is per kind, so every kind keeps its hits; a key's own task (jump) comes first.
        const all = [...(results.jump ? [results.jump] : []), ...results.groups.flatMap((g) => g.hits).filter((h) => h.id !== results.jump?.id)]
        const hits = all.map((h) => ({
          kind: h.kind,
          project: h.projectKey,
          ...(h.taskKey === null ? {} : { key: h.taskKey }),
          ...(h.slug === null ? {} : { slug: h.slug }),
          title: h.title,
          snippet: h.snippet,
          ...(h.taskKey === null ? {} : { link: celloTaskLink(h.taskKey, deps.flavor) }),
        }))
        const truncated = results.groups.some((g) => g.total > g.hits.length)
        return { summary: `${hits.length} ${hits.length === 1 ? "result" : "results"} for "${args.query}"`, body: { hits, truncated } }
      }),
    ),
    define(
      "activity_list",
      "A project's recent activity, newest first: who changed what.",
      { project, limit: z.number().int().min(1).max(50).optional().describe("Default 25.") },
      Effect.fn("tools.activity_list")(function* (args) {
        const ref = yield* projectOf(args.project)
        const page = yield* (yield* CelloClient)["activity.list"]({ project: ref, limit: args.limit ?? 25 })
        const board = deps.board()
        const items = activityRows(page.events, board).map((row) => {
          const key = row.target.kind === "task" ? board.tasks[row.target.taskId]?.key ?? null : null
          return { at: new Date(row.ts).toISOString(), who: board.actors[row.actorId]?.name ?? "Someone", what: row.text, key, ...(key === null ? {} : { link: celloTaskLink(key, deps.flavor) }) }
        })
        return { summary: `Read ${items.length} activity ${items.length === 1 ? "item" : "items"} in ${ref.key}`, body: { items } }
      }),
    ),
    define(
      "doc_get",
      "A doc, spec or page by its slug, as task_get and search list them.",
      { project, slug: z.string().min(1) },
      Effect.fn("tools.doc_get")(function* (args) {
        const ref = yield* projectOf(args.project)
        const doc = yield* (yield* CelloClient)["document.get"]({ project: ref, slug: args.slug })
        return {
          summary: `Read ${doc.title}`,
          body: { title: doc.title, kind: doc.kind, body: cut(doc.body, 12_288), truncated: [...doc.body].length > 12_288 },
        }
      }),
    ),
  ]
}

// The write tools. Each call reaches its handler only after a card was approved (ChatAgent's canUseTool), and the
// handler runs only the input that was approved, under command ids from its tool call, with the versions the card
// showed: an SDK replay of the call writes nothing twice, and a change someone made since is refused.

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

export type WriteInput<T extends WriteTool> = z.infer<z.ZodObject<(typeof WRITE_SHAPES)[T]>>

/** A call's input as the tool reads it, or the sentence for one that doesn't fit. */
export const parseWriteInput = <T extends WriteTool>(tool: T, input: unknown): { readonly input: WriteInput<T> } | { readonly problem: string } => {
  const parsed = z.object(WRITE_SHAPES[tool]).safeParse(input)
  return parsed.success
    ? { input: parsed.data as unknown as WriteInput<T> }
    : { problem: `The ${tool} call doesn't fit its schema: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}.` }
}

/** The input with only the rows left checked on the card. */
export const keptInput = <T extends WriteTool>(tool: T, input: WriteInput<T>, kept: ReadonlyArray<number>): WriteInput<T> => {
  const keep = <A>(list: ReadonlyArray<A>) => list.filter((_, i) => kept.includes(i))
  const value = input as Record<string, unknown>
  if (tool === "task_create" || tool === "task_change") return { ...value, items: keep(value.items as unknown[]) } as unknown as WriteInput<T>
  if (tool === "task_archive") return { ...value, keys: keep(value.keys as unknown[]) } as unknown as WriteInput<T>
  return input
}

/** Chat's limits: an answer to each RPC within 10 s, no new RPC after 90 s, both under the SDK's 120 s per call. */
const limitsFor = (signal: AbortSignal | undefined): Limits => ({ rpc: "10 seconds", total: "90 seconds", ...(signal ? { signal } : {}) })

/** Why the item that stopped a batch failed, in a sentence that says what to do next. */
export const failureText = (key: string, failure: Failure, partly: boolean): string => {
  const { error } = failure
  if (error._tag === "OutcomeUnknown") return `${key} may or may not have changed. Read it with task_get before trying again.`
  const why = error._tag === "VersionConflict" ? `${key} was changed by ${error.changedBy} since you read it; read it again.` : `${key}: ${toolErrorText(error)}`
  return partly ? `${why} Part of its change went in; read it with task_get.` : why
}

const UNCHECKED_NOTE = "Lucas unchecked these on the card, so they weren't changed. Don't retry them unless he asks."

/** A write row's line: the one item done, all moved to one column, or how many of how many. */
export const writeRowSummary = (tool: string, items: ItemResult): string => {
  const total = items.done.length + (items.failed ? 1 : 0) + items.notRun.length
  if (items.failed === null && items.notRun.length === 0 && items.done.length === 1) return items.done[0]!.summary
  const moved = items.done.map((d) => /^Moved \S+ to (.+)$/.exec(d.summary)?.[1])
  if (items.done.length === total && moved[0] !== undefined && moved.every((to) => to === moved[0])) return `Moved ${count(Array(total))} to ${moved[0]}`
  const past = { task_create: "Created", task_change: "Changed", task_archive: "Archived", task_comment: "Commented on" }[tool] ?? "Did"
  return items.done.length === total ? `${past} ${count(Array(total))}` : `${items.done.length} of ${count(Array(total))} done`
}

/** One line for a changed task: "Moved CEL-12 to In Progress", or "Changed CEL-12: renamed, labelled ui". */
const changeSummary = (item: ChangeItem, changed: Changed): string => {
  const { detail } = changed
  const label = (name: string) => detail.labels.find((l) => sameName(l.name, name))?.name ?? name
  const parts = [
    ...(item.title === undefined ? [] : ["renamed"]),
    ...(item.description === undefined ? [] : ["description rewritten"]),
    ...(changed.update && item.priority !== undefined ? [`priority ${PRIORITY_LABELS[changed.update.result.priority].toLowerCase()}`] : []),
    ...(item.dueDate === undefined ? [] : [item.dueDate === null ? "no due date" : `due ${item.dueDate}`]),
    ...(item.parent === undefined ? [] : [item.parent === null ? "no parent" : `under ${item.parent.toUpperCase()}`]),
    ...(item.addLabels?.length ? [`labelled ${item.addLabels.map(label).join(", ")}`] : []),
    ...(item.removeLabels?.length ? [`unlabelled ${item.removeLabels.map(label).join(", ")}`] : []),
    ...(changed.milestone
      ? [changed.milestone.result.milestoneId === null ? "out of its milestone" : `in ${detail.milestones.find((m) => m.id === changed.milestone!.result.milestoneId)?.name ?? "its milestone"}`]
      : []),
    ...(changed.moved
      ? [item.column === undefined ? "reordered" : `moved to ${detail.statuses.find((st) => st.id === changed.moved!.result.statusId)?.name ?? item.column}`]
      : []),
  ]
  const key = detail.task.key
  return parts.length === 1 && parts[0]!.startsWith("moved to ") ? `Moved ${key} to ${parts[0]!.slice(9)}` : `Changed ${key}: ${parts.join(", ")}`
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
      if (approval === null) {
        deps.finished(id, NOT_APPROVED)
        return { isError: true, content: [{ type: "text", text: NOT_APPROVED }] }
      }
      const signal = (extra as { signal?: AbortSignal } | null)?.signal
      const exit = await deps.run(Effect.exit(Effect.suspend(() => run(args as WriteInput<T>, approval, limitsFor(signal)))))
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

  /** The batch's items: done in order, the one that stopped it, the ones never tried. */
  const resultOf = (
    labels: ReadonlyArray<string>,
    done: ReadonlyArray<{ readonly key: string; readonly title: string; readonly summary: string }>,
    outcome: { readonly used: ReadonlyArray<string>; readonly committed: ReadonlyArray<string>; readonly failed: Failure | null },
    baseId: string,
  ): WriteResult => {
    const { failed } = outcome
    const partly = failed !== null && outcome.committed.some((c) => c.startsWith(`${baseId}:${failed.item}:`))
    const items: ItemResult = {
      done: done.map((d) => ({ ...d, link: link(d.key) })),
      failed: failed === null ? null : { key: labels[failed.item]!, message: failureText(labels[failed.item]!, failed, partly) },
      notRun: labels.slice(failed === null ? done.length : failed.item + 1),
    }
    return { ok: failed === null && items.notRun.length === 0, items, commandIds: outcome.used, committed: outcome.committed }
  }

  return [
    define(
      "task_create",
      "Create tasks in one project: every task of one request in one call. Each new task goes to Backlog unless a column is named.",
      Effect.fn("tools.task_create")(function* (input, approval, limits) {
        const project = yield* projectRef(deps.board(), deps.scope(), input.project)
        const outcome = yield* (yield* TaskActions).create(commandIds.fromBase(approval.baseId), { project, items: input.items, limits })
        const column = (id: string) => outcome.context.statuses.find((st) => st.id === id)?.name ?? "?"
        const done = outcome.result.map(({ result: t }) => ({ key: t.key, title: t.title, summary: `Created ${t.key} in ${column(t.statusId)}` }))
        return resultOf(input.items.map((i) => i.title), done, outcome, approval.baseId)
      }),
    ),
    define(
      "task_change",
      "Change tasks: title, description, priority, due date, parent, labels, milestone, column or place. Put every task of one request in one call, one item per task.",
      Effect.fn("tools.task_change")(function* (input, approval, limits) {
        const outcome = yield* (yield* TaskActions).change(commandIds.fromBase(approval.baseId), { items: input.items, expect: approval.versions, limits })
        const done = outcome.result.map((changed, i) => ({ key: changed.detail.task.key, title: changed.detail.task.title, summary: changeSummary(input.items[i]!, changed) }))
        return resultOf(input.items.map((i) => i.key.toUpperCase()), done, outcome, approval.baseId)
      }),
    ),
    define(
      "task_comment",
      "Add a comment to a task. Prefer this to rewriting a description, unless asked to rewrite it.",
      Effect.fn("tools.task_comment")(function* (input, approval, limits) {
        const outcome = yield* (yield* TaskActions).comment(commandIds.fromBase(approval.baseId), { key: input.key, body: input.body, limits })
        const { task } = (yield* (yield* TaskActions).get(input.key)).detail
        const done = outcome.result === null ? [] : [{ key: task.key, title: task.title, summary: `Commented on ${task.key}` }]
        return resultOf([task.key], done, outcome, approval.baseId)
      }),
    ),
    define(
      "task_archive",
      "Archive tasks: they leave the board and lists, and can be brought back from the board.",
      Effect.fn("tools.task_archive")(function* (input, approval, limits) {
        const outcome = yield* (yield* TaskActions).archive(commandIds.fromBase(approval.baseId), { keys: input.keys, limits })
        const done = outcome.result.map(({ result: t }) => ({ key: t.key, title: t.title, summary: `Archived ${t.key}` }))
        return resultOf(input.keys.map((k) => k.toUpperCase()), done, outcome, approval.baseId)
      }),
    ),
  ]
}
