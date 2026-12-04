// Cello chat's tool helpers (CEL-153): what a tool row, a card and an error say. The tools themselves are the MCP
// tools (@cello/mcp, CEL-244), served in-process as `cello` (chatTools.ts, ClaudeQuery.ts).
import { describeFailure } from "@cello/client/commands/describeError"
import type { BoardState } from "@cello/client/sync/applyEvents"
import { projectsOf } from "@cello/client/sync/selectors"
import type { ProjectRef } from "@cello/contract/entities"
import type { NotFound } from "@cello/contract/errors"
import { CARD_EDGE, MAX_SENT_INPUT } from "@cello/domain/chat"
import { findNamed, type NameProblem, nameProblemText } from "@cello/domain/names"
import { showHidden } from "@cello/domain/origin"
import { oneLine } from "@cello/text/cut"
import { plural } from "@cello/domain/words"
import type { ToolKind } from "@cello/mcp/tools"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"
import type * as Tool from "effect/ai/Tool"
import type { NamesNotFound } from "@cello/client/TaskActions"
import type { ChatScope } from "./boardContext.ts"

/** What a tool call answers the model, as an MCP tools/call result. */
export interface ToolResult {
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>
  readonly structuredContent?: object
  readonly isError?: boolean
}

/** One tool as chat serves it: the MCP tool's name, kind and description, its input's JSON schema, and its handler. */
export interface ChatTool {
  readonly name: string
  readonly kind: ToolKind
  readonly description: string
  readonly inputSchema: ReturnType<typeof Tool.getJsonSchemaFromSchema>
  readonly handler: (args: unknown, extra: unknown) => Promise<ToolResult>
}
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
    return entity === "task" ? `No task ${id}. Find it with task_list or cello_search.` : `No ${entity} "${id}".`
  }
  return describeFailure(error)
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
  // oxlint-disable-next-line typescript/no-misused-spread -- code points on purpose, as in cut (@cello/text/cut)
  const chars = [...showHidden(JSON.stringify(input, null, 2) ?? "", "\n")]
  if (chars.length <= MAX_SENT_INPUT) return { input: chars.join(""), tail: null, length: chars.length }
  return { input: chars.slice(0, MAX_SENT_INPUT - CARD_EDGE).join(""), tail: chars.slice(-CARD_EDGE).join(""), length: chars.length }
}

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
    case "cello_search":
      return `Searching "${text("query")}"`
    case "cello_context":
      return "Reading the board"
    case "cello_related":
      return `Reading what's linked to ${text("key")}`
    case "activity_list":
      return "Reading activity"
    case "doc_get":
      return `Reading ${text("slug")}`
    case "task_create":
      return `Creating ${count(raw, "items")}`
    case "task_update":
    case "task_change":
      return `Changing ${count(raw, "items")}`
    case "task_comment":
      return `Commenting on ${text("key")}`
    case "task_archive":
      return `Archiving ${count(raw, "keys")}`
    case "task_unarchive":
      return `Restoring ${count(raw, "keys")}`
    case "task_react":
      return `Reacting on ${text("key")}`
    case "comment_update":
      return `Editing a comment on ${text("key")}`
    case "comment_delete":
      return `Deleting a comment on ${text("key")}`
    case "label_list":
      return "Reading labels"
    case "milestone_list":
      return "Reading milestones"
    case "doc_list":
      return "Reading pages"
    case "label_save":
      return `Saving label ${text("name")}`
    case "label_archive":
      return `Archiving label ${text("name")}`
    case "milestone_save":
      return `Saving milestone ${text("name")}`
    case "milestone_close":
      return `${Predicate.hasProperty(raw, "reopen") && raw.reopen === true ? "Reopening" : "Closing"} milestone ${text("name")}`
    case "column_save":
      return `Saving column ${text("name")}`
    case "column_delete":
      return `Deleting column ${text("name")}`
    case "project_save":
      return `Saving project ${stringField(raw, "project") ?? text("name")}`
    case "workspace_save":
      return `Creating workspace ${text("name")}`
    case "doc_publish":
      return "Publishing a page"
    case "doc_archive":
      return `Archiving ${text("slug")}`
  }
  return actionOf(tool)
}

/** A tool with no words of its own, by its name: "milestone_save" reads "Milestone save". */
export const actionOf = (tool: string) => tool.charAt(0).toUpperCase() + tool.slice(1).replaceAll("_", " ")

/** A server's name in a tool's: no `_` at either end (mcpServers.ts), so `cello_` never reads as `cello`. */
const TOOL_NAME = /^mcp__([A-Za-z0-9-](?:[A-Za-z0-9_-]*?[A-Za-z0-9-])?)__(.+)$/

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
