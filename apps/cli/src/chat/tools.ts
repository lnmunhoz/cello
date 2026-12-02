// Cello chat's tools (CEL-153): the in-process MCP server `cello` that the user's claude calls (the writes are in
// writeTools.ts). The SDK's tool()
// takes zod shapes, so zod lives here and nowhere else; when the board serves /mcp, chat connects to it and these
// go. Each handler decodes (the SDK checks the shape), calls one TaskActions method or RPC and maps the result to
// what the model reads: keys and names, never ids. Errors come back as one sentence that says how to fix the call.
import type { BatchResult } from "@cello/client/batch"
import { CelloClient } from "@cello/client/client"
import { describeFailure } from "@cello/client/commands/describeError"
import { activityRows } from "@cello/client/activity"
import type { BoardState } from "@cello/client/sync/applyEvents"
import { projectsOf } from "@cello/client/sync/selectors"
import type { Label, Milestone, ProjectRef, Status, Task } from "@cello/contract/entities"
import type { NotFound } from "@cello/contract/errors"
import { CARD_EDGE, MAX_SENT_INPUT } from "@cello/domain/chat"
import { findNamed, type NameProblem, nameProblemText, nameOf, PRIORITY_LABELS } from "@cello/domain/names"
import { showHidden } from "@cello/domain/origin"
import { plural } from "@cello/domain/words"
import { celloTaskLink } from "@cello/release/celloLink"
import type { Flavor } from "@cello/release/flavor"
import type { SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk"
import * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Predicate from "effect/Predicate"
import { z } from "zod"
import { type NamesNotFound, TaskActions } from "@cello/client/TaskActions"
import type { ChatScope } from "./boardContext.ts"

/** One tool as the SDK's tool() takes it. */
export interface ChatTool {
  readonly name: string
  readonly description: string
  readonly shape: z.ZodRawShape
  readonly handler: SdkMcpToolDefinition["handler"]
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
export type WriteResult = BatchResult

/** A call the tool itself refuses, with the sentence that says how to fix it. */
export class ToolProblem extends Data.TaggedError("ToolProblem")<{ readonly message: string }> {}

/** Claude Code passes the tool call's id in `_meta` (measured on 2.1.274; undocumented, so null when missing). */
export const toolUseIdOf = (extra: unknown): string | null => {
  const meta = Predicate.hasProperty(extra, "_meta") ? extra._meta : undefined
  const id = Predicate.hasProperty(meta, "claudecode/toolUseId") ? meta["claudecode/toolUseId"] : undefined
  return typeof id === "string" ? id : null
}

/** The SDK's signal for this tool call, when it passes one. */
export const toolSignalOf = (extra: unknown): AbortSignal | undefined => {
  const signal = Predicate.hasProperty(extra, "signal") ? extra.signal : undefined
  // oxlint-disable-next-line @nkzw/no-instanceof -- AbortSignal is a platform class from this realm; nothing else tells one apart
  return signal instanceof AbortSignal ? signal : undefined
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
  const [word, many] = KINDS[problem.kind]
  const where = projectKey !== null && problem.kind !== "project" ? { projectKey } : {}
  return `${nameProblemText(problem, { word, ...where })}. ${many}: ${problem.names.join(", ") || "none"}.`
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

/** A guard for one tagged error, by its tag. */
const isTag = <E extends { readonly _tag: string }>(tag: E["_tag"]) => (error: unknown): error is E => Predicate.isTagged(error, tag)
const isToolProblem = isTag<ToolProblem>("ToolProblem")
const isNamesNotFound = isTag<NamesNotFound>("NamesNotFound")
const isNotFound = isTag<NotFound>("NotFound")

/** The sentence a failed call returns to the model. */
export const toolErrorText = (error: unknown): string => {
  if (isToolProblem(error)) return error.message
  if (isNamesNotFound(error)) return error.problems.map((p) => problemText(p, p.projectKey)).join(" ")
  if (isNotFound(error)) {
    const { entity, id } = error
    return entity === "task" ? `No task ${id}. Find it with task_list or search.` : `No ${entity} "${id}".`
  }
  return describeFailure(error)
}

/** `text` cut to `max` characters, by code point so an emoji never splits in half. */
export const cut = (text: string, max: number) => {
  // oxlint-disable-next-line typescript/no-misused-spread -- code points on purpose: the cut never splits a surrogate pair (tools.test.ts)
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text
}

/**
 * An MCP call's input as its card gets it (CEL-241): formatted JSON with what doesn't show written out, line breaks
 * kept; past MAX_SENT_INPUT characters, its start and its last CARD_EDGE, with the length of all of it.
 */
/** What a card shows of an input: see ExternalApproval. */
export interface CardInput {
  readonly input: string
  readonly tail: string | null
  readonly length: number
}

export const cardInput = (input: unknown): CardInput => {
  // oxlint-disable-next-line typescript/no-misused-spread -- code points on purpose, as in cut
  const chars = [...showHidden(JSON.stringify(input, null, 2) ?? "", "\n")]
  if (chars.length <= MAX_SENT_INPUT) return { input: chars.join(""), tail: null, length: chars.length }
  return { input: chars.slice(0, MAX_SENT_INPUT - CARD_EDGE).join(""), tail: chars.slice(-CARD_EDGE).join(""), length: chars.length }
}

/** `text` on one line: every run of whitespace one space, trimmed, then cut to `max`. */
export const oneLine = (text: string, max: number) => cut(text.replaceAll(/\s+/g, " ").trim(), max)

const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi

/**
 * An error from one of the user's servers as the thread shows and keeps it: each address cut to its host (no
 * userinfo, path or query, where a key can sit), what doesn't show written out, then on one line.
 */
export const externalError = (text: string) =>
  oneLine(showHidden(text.replaceAll(URL_IN_TEXT, (url) => {
    try {
      return new URL(url).host || "a link"
    } catch {
      return "a link"
    }
  }), " \t\n\r"), 300)

/** task_get's longest subtask and doc lists. */
const MAX_LISTED = 20

type Names = { readonly statuses: ReadonlyArray<Status>; readonly labels: ReadonlyArray<Label>; readonly milestones: ReadonlyArray<Milestone> }

const rowOf = (task: Task, names: Names, flavor: Flavor) => ({
  key: task.key,
  title: task.title,
  column: nameOf(names.statuses, task.statusId),
  priority: PRIORITY_LABELS[task.priority].toLowerCase(),
  labels: task.labelIds.flatMap((id) => names.labels.find((l) => l.id === id)?.name ?? []),
  milestone: nameOf(names.milestones, task.milestoneId, null),
  link: celloTaskLink(task.key, flavor),
})

export const PRIORITIES = ["urgent", "high", "medium", "low", "none"] as const

/** The row's line while a call runs, from its input (the SDK's, not yet checked). */
export const startSummary = (tool: string, raw: unknown): string => {
  // As the model sent it, before its input is checked: a number prints as one, a missing field as "undefined".
  const text = (name: string) => String(Predicate.hasProperty(raw, name) ? raw[name] : undefined)
  switch (tool) {
    case "task_list": {
      const column = stringField(raw, "column")
      return `Listing tasks${column === undefined ? "" : ` in ${column}`}`
    }
    case "task_get":
      return `Reading ${text("key")}`
    case "search":
      return `Searching "${text("query")}"`
    case "activity_list":
      return "Reading activity"
    case "doc_get":
      return `Reading ${text("slug")}`
    case "task_create":
      return `Creating ${count(raw, "items")}`
    case "task_change":
      return `Changing ${count(raw, "items")}`
    case "task_comment":
      return `Commenting on ${text("key")}`
    case "task_archive":
      return `Archiving ${count(raw, "keys")}`
  }
  return tool
}

/** A server's name in a tool's: no `_` at either end (mcpServers.ts), so `cello_` never reads as `cello`. */
const TOOL_NAME = /^mcp__([A-Za-z0-9-](?:[A-Za-z0-9_-]*?[A-Za-z0-9-])?)__([^_].*)$/

/**
 * A tool call's name as claude sends it, `mcp__<server>__<tool>`: `server` null for Cello's own. `servers`: the
 * names the query loaded, which decide first; without them, the server's name is the shortest that fits.
 */
export interface ToolName {
  readonly server: string | null
  readonly tool: string
}

export const splitToolName = (name: string, servers: ReadonlyArray<string> = []): ToolName => {
  const loaded = servers.find((s) => name.startsWith(`mcp__${s}__`))
  if (loaded !== undefined) return { server: loaded, tool: name.slice(`mcp__${loaded}__`.length) }
  const match = TOOL_NAME.exec(name)
  if (match === null) return { server: null, tool: name }
  return { server: match[1] === "cello" ? null : match[1]!, tool: match[2]! }
}

/** A call to one of the user's servers, on one line: its input as JSON, what doesn't show written out, cut. Untrusted text. */
export const externalSummary = (input: unknown): string => oneLine(showHidden(JSON.stringify(input) ?? ""), 120)

/** `input[name]` of a value not yet checked, when it's a string. */
export const stringField = (input: unknown, name: string): string | undefined => {
  const value = Predicate.hasProperty(input, name) ? input[name] : undefined
  return typeof value === "string" ? value : undefined
}

/** How many tasks the list `input[name]` names. */
const count = (input: unknown, name: string) => {
  const list = Predicate.hasProperty(input, name) ? input[name] : undefined
  return plural(Array.isArray(list) ? list.length : 0, "task")
}

export const readTools = (deps: ToolDeps): ReadonlyArray<ChatTool> => {
  const define = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    run: (args: z.infer<ReturnType<typeof z.object<S>>>) => Effect.Effect<{ readonly summary: string; readonly body: unknown }, unknown, CelloClient | TaskActions>,
  ): ChatTool => ({
    name,
    description,
    shape,
    handler: async (raw, extra) => {
      // The SDK checked the call against the shape already; this gives it the shape's type.
      const args = z.object(shape).safeParse(raw)
      const exit = await deps.run(Effect.exit(Effect.suspend(() => (args.success ? run(args.data) : Effect.fail(new ToolProblem({ message: args.error.message }))))))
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
          summary: `Looked at ${plural(tasks.length, "task")} in ${list.project.key}`,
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
          author: nameOf(detail.actors, c.actorId, "Someone"),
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
        return { summary: `${plural(hits.length, "result")} for "${args.query}"`, body: { hits, truncated } }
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
        return { summary: `Read ${plural(items.length, "activity item")} in ${ref.key}`, body: { items } }
      }),
    ),
    define(
      "doc_get",
      "A doc, spec or page by its slug, as task_get and search list them.",
      { project, slug: z.string().min(1) },
      Effect.fn("tools.doc_get")(function* (args) {
        const ref = yield* projectOf(args.project)
        const doc = yield* (yield* CelloClient)["document.get"]({ project: ref, slug: args.slug })
        const body = cut(doc.body, 12_288)
        return {
          summary: `Read ${doc.title}`,
          body: { title: doc.title, kind: doc.kind, body, truncated: body !== doc.body },
        }
      }),
    ),
  ]
}
