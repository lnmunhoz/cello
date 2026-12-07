// Cello's MCP tools (CEL-239, CEL-244): every board action the CLI has, as 28 tools. Each decodes its input (Effect Schema),
// calls one TaskActions method or shared step (@cello/client/boardActions) or one RPC, and answers the text the CLI
// prints plus the --json shape, with the cello:// links to put in replies. Failures are the CLI's sentences.
import { type BatchResult, batchResult, changeSummary, itemResultText } from "@cello/client/batch"
import {
  activityOf,
  archiveLabel,
  createColumn,
  createLabel,
  createMilestone,
  createProject,
  createWorkspace,
  deleteColumn,
  deleteComment,
  docHistory,
  editColumn,
  editComment,
  editMilestone,
  editProject,
  findColumn,
  findLabel,
  findMilestoneNamed,
  freshIds,
  type Hints,
  reactToComment,
  setMilestoneState,
  updateLabel,
  type WriteIds,
} from "@cello/client/boardActions"
import { CelloClient, newCommandId } from "@cello/client/client"
import {
  activityTaskKeys,
  activityText,
  columnCreatedText,
  columnDeletedText,
  columnEditedText,
  commentDeletedText,
  commentEditedText,
  projectCreatedText,
  projectEditedText,
  workspaceCreatedText,
} from "@cello/client/output/board"
import { archivedDocText, docHistoryText, docListText, publishedText, replyLine } from "@cello/client/output/docs"
import { CliFailure, namesFailure, tooBigText } from "@cello/client/output/errors"
import { labelArchivedText, labelLine, labelListText, labelUpdatedText } from "@cello/client/output/labels"
import { milestoneEditedText, milestoneLine, milestoneListText, milestoneShowText, milestoneStateText } from "@cello/client/output/milestones"
import { relatedText } from "@cello/client/output/related"
import { kindsOf, searchText } from "@cello/client/output/search"
import { commentedText, contextText, type createdText, reactedText, taskDetailText, taskListText } from "@cello/client/output/tasks"
import { type ChangeItem, commandIds, limitsFor, TaskActions } from "@cello/client/TaskActions"
import { DocumentKind, LABEL_GROUPS, type ProjectRef, STATUS_KINDS, type Task } from "@cello/contract/entities"
import type { UploadedFile } from "@cello/contract/rpcs"
import type { WriteRef } from "@cello/domain/chat"
import { nameOf } from "@cello/domain/names"
import { cleanReaction } from "@cello/domain/reaction"
import { celloOpenLink, celloTaskLink } from "@cello/release/celloLink"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import { cut } from "@cello/text/cut"
import { pagePath } from "@cello/text/document"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Base64 from "effect/encoding/Base64"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { LocalFiles, McpBoard, type ReadCaps, ToolCall } from "./McpBoard.ts"

/** What a tool answers: the CLI's text, the --json shape (with `links`), and whether it's an error. */
export interface Reply {
  readonly text: string
  /** None for a call that failed before it ran. */
  readonly data?: object
  readonly isError?: boolean
  /** A task batch's items and command ids, for Cello chat's row; never sent over MCP. */
  readonly batch?: BatchResult
  /** The milestone or page a write made or changed, for Cello chat's row to open (CEL-254); never sent over MCP. */
  readonly ref?: WriteRef
}

/**
 * CLI flags a tool takes under another name, and why. The parity test checks every flag against them, and a call that
 * passes the flag's name is told the tool's.
 */
export const RENAMED_FLAGS = new Map<string, { readonly field: string; readonly why: string }>([
  ["status", { field: "column", why: "the board calls them columns; the CLI's --status is the older word" }],
  ["label", { field: "labels", why: "a list of names in one field, where the CLI repeats --label" }],
  ["task", { field: "tasks", why: "a list of keys in one field, where the CLI repeats --task" }],
  ["kind", { field: "kinds", why: "cello_search takes a list of kinds, where the CLI takes them comma-separated" }],
  ["attach", { field: "files", why: "files go as data or a path, one field for both" }],
  ["asset", { field: "files", why: "files go as data or a path, one field for both" }],
  ["move-to", { field: "moveTo", why: "fields are camelCase" }],
])

/** Every field name in a JSON schema (a tool's input), at any depth. */
export const fieldsIn = (schema: unknown): ReadonlyArray<string> =>
  Predicate.isObjectOrArray(schema)
    ? Object.entries(schema).flatMap(([key, value]) =>
      key === "properties" && Predicate.isObject(value) ? [...Object.keys(value), ...Object.values(value).flatMap(fieldsIn)] : fieldsIn(value)
    )
    : []

/** read: changes nothing. write: changes the board. destructive: archives (hides) something. */
export type ToolKind = "read" | "write" | "destructive"

export type ToolNeeds = CelloClient | TaskActions | McpBoard

export interface CelloTool {
  readonly name: string
  readonly kind: ToolKind
  readonly description: string
  /** The input's schema, for the JSON schema a client sees. */
  readonly params: Schema.Top
  /** Decodes a call's input (an unknown field is refused, every problem reported), then answers the run on it. */
  readonly decode: (payload: unknown) => Effect.Effect<Effect.Effect<Reply, unknown, ToolNeeds>, Schema.SchemaError>
  /** Why a call with this input would be refused before reading the board (nothing to change), or null: Cello chat asks before its card. */
  readonly refusal: (payload: unknown) => string | null
}

/** A call's input, decoded: an unknown field is refused, and every problem reported. */
export const decodeInput = <S extends Schema.Top & { readonly DecodingServices: never }>(params: S, payload: unknown) =>
  Schema.decodeUnknownEffect(params)(payload, { onExcessProperty: "error", errors: "all" })

type Fields = { readonly [k: string]: Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never } }

const tool = <F extends Fields>(
  name: string,
  kind: ToolKind,
  description: string,
  fields: F,
  run: (input: Schema.Struct<F>["Type"]) => Effect.Effect<Reply, unknown, ToolNeeds>,
  refuses: (input: Schema.Struct<F>["Type"]) => string | null = () => null,
): CelloTool => {
  const params = Schema.Struct(fields)
  return {
    name,
    kind,
    description,
    params,
    decode: (payload) =>
      Effect.map(decodeInput(params, payload), (input) => {
        const why = refuses(input)
        return why === null ? run(input) : Effect.fail(new CliFailure({ message: why }))
      }),
    refusal: (payload) => {
      const decoded = Schema.decodeUnknownExit(params)(payload, { onExcessProperty: "error" })
      return Exit.isSuccess(decoded) ? refuses(decoded.value) : null
    },
  }
}

// ── inputs ─────────────────────────────────────────────────────────────────────────────────────

const described = <S extends Schema.Top>(schema: S, description: string) => schema.annotate({ description })
const optional = <S extends Schema.Top>(schema: S, description: string) => Schema.optionalKey(described(schema, description))

const project = optional(Schema.String, "A project key, e.g. CEL. Left out: the project of the folder the server runs in.")
const key = described(Schema.NonEmptyString, "A task key, e.g. CEL-12.")
const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))
const PRIORITIES = Schema.Literals(["urgent", "high", "medium", "low", "none"])
const names = Schema.Array(Schema.NonEmptyString)
const batch = <S extends Schema.Top>(item: S) => Schema.Array(item).check(Schema.isMinLength(1), Schema.isMaxLength(25))

const FileInput = Schema.Struct({
  path: optional(
    Schema.NonEmptyString,
    "A file under the folder `cello mcp` was started in, by its path from there; files elsewhere, dotfiles and files in dot-folders go as data. Only with `cello mcp` on your machine, started in a project folder (not / or your home folder).",
  ),
  data: optional(Schema.String, "The file's bytes, base64. Send with name."),
  name: optional(Schema.NonEmptyString, "The file's name with its extension, e.g. shot.png; links in the markdown find it by this name."),
})
const files = optional(Schema.Array(FileInput), `Files to upload: path, or data and name. Up to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB each.`)

/** The task writes' inputs, which Cello chat's cards read (chat/preview.ts). */
export const TASK_INPUTS = {
  task_create: Schema.Struct({
    project,
    items: batch(Schema.Struct({
      title: Schema.NonEmptyString,
      description: optional(Schema.String, "Markdown."),
      column: optional(Schema.String, "A column by name. Left out: Backlog."),
      priority: Schema.optionalKey(PRIORITIES),
      labels: optional(names, "Label names; unknown ones are refused with close matches."),
      milestone: optional(Schema.String, "An open milestone by name, or none."),
      parent: optional(Schema.String, "The parent task's key."),
      dueDate: optional(Day, "YYYY-MM-DD."),
    })),
  }),
  task_update: Schema.Struct({
    items: batch(Schema.Struct({
      key,
      version: optional(Schema.Int, "The task's version when you read it (task_get): a change since then is refused."),
      title: Schema.optionalKey(Schema.NonEmptyString),
      description: optional(Schema.String, "Replaces the whole description."),
      priority: Schema.optionalKey(PRIORITIES),
      dueDate: optional(Schema.NullOr(Day), "YYYY-MM-DD; null removes it."),
      parent: optional(Schema.NullOr(Schema.String), "The parent's key; null takes it out of its parent."),
      addLabels: Schema.optionalKey(names),
      removeLabels: Schema.optionalKey(names),
      milestone: optional(Schema.String, "A milestone by name, or none to take it out."),
      column: optional(Schema.String, "Move it to this column, by name."),
      before: optional(Schema.String, "Place it just above this task."),
      after: optional(Schema.String, "Place it just below this task."),
    })),
  }),
  task_comment: Schema.Struct({ key, body: optional(Schema.String, "The comment, in markdown."), files }),
  task_archive: Schema.Struct({ keys: batch(key) }),
}

// ── helpers ────────────────────────────────────────────────────────────────────────────────────

/** "Pass project": with the keys of the workspace's projects (Cello chat's, else the first), archived ones left out. */
const noProject = Effect.gen(function* () {
  const board = yield* McpBoard
  const { projects } = yield* (yield* CelloClient)["snapshot.get"](board.workspaceId === undefined ? {} : { scope: { workspaceId: board.workspaceId } })
  const keys = projects.filter((p) => p.archivedAt === null).map((p) => p.key)
  return yield* new CliFailure({ message: `No project here: pass project, one of ${keys.join(", ") || "none yet"}.` })
})

/** The project a call is about: `project`, else the server's folder's; with neither, the keys to pick from. */
const projectOf = (wanted: string | undefined) =>
  Effect.gen(function* () {
    if (wanted !== undefined) return { key: wanted } satisfies ProjectRef
    const board = yield* McpBoard
    return board.project ?? (yield* noProject)
  })

/** Whose columns a call is about: the project's workspace's, else Cello chat's workspace (on All projects). */
const columnScopeOf = (wanted: string | undefined) =>
  Effect.gen(function* () {
    const board = yield* McpBoard
    if (wanted !== undefined || board.project !== null || board.workspaceId === undefined) return yield* projectOf(wanted)
    return { workspaceId: board.workspaceId }
  })

const taskLink = (taskKey: string) => Effect.map(McpBoard, (board) => celloTaskLink(taskKey, board.flavor))

/** A page's URL on the board and its cello:// link. */
const pageLinks = (projectKey: string, slug: string) =>
  Effect.map(McpBoard, (board) => {
    const url = `${board.httpUrl}${pagePath(projectKey, slug)}`
    return { url, link: celloOpenLink(url, board.flavor) }
  })

/** The project's key, for page links: read before a write, so a failed read never hides a write that went in. */
const projectKeyOf = (ref: ProjectRef) => Effect.flatMap(CelloClient, (client) => Effect.map(client["label.list"]({ project: ref }), (list) => list.project.key))

/** A link for each task key, by key. */
const taskLinks = (keys: ReadonlyArray<string>) =>
  Effect.map(McpBoard, (board) => Object.fromEntries([...new Set(keys)].map((k) => [k, celloTaskLink(k, board.flavor)])))

const now = Clock.currentTimeMillis

/** Where to look next, named as tools and fields. */
const HINTS: Hints = {
  labelList: "label_list",
  color: "color",
  taskGet: (key) => `task_get ${key}`,
  moveTo: "moveTo",
  columnEdit: "rename, color, category, hidden, before or after",
  projectEdit: "name, color, description, or several",
}

/**
 * A task write's command ids' base and limits: Cello chat's tool call (ToolCall) when there is one, else fresh. The
 * limits are chat's, so a write whose answer is lost (the box restarting) is reported as may-or-may-not, with what
 * went in before it.
 */
const callIds = Effect.map(Effect.serviceOption(ToolCall), (call) =>
  Option.match(call, {
    onNone: () => ({ base: newCommandId(), limits: limitsFor(undefined) }),
    onSome: ({ baseId, signal }) => ({ base: baseId, limits: limitsFor(signal) }),
  }))

/**
 * A write's command ids, for the shared steps (boardActions): from Cello chat's tool call, `<baseId>:<rpc>`, so a
 * replay of the call writes nothing twice, and refused once Stop aborted its signal; else fresh.
 */
const writeIds = Effect.map(Effect.serviceOption(ToolCall), (call): WriteIds =>
  Option.match(call, {
    onNone: () => freshIds,
    onSome: ({ baseId, signal }) => (rpc) =>
      signal?.aborted === true ? Effect.fail(new CliFailure({ message: STOPPED })) : Effect.succeed(`${baseId}:${rpc}`),
  }))

/** A write that Stop ended before it started. */
const STOPPED = "Stopped before it ran: nothing was changed."

/** The `name` of a base64 file, refused when it would point outside the upload ("../x", "a/b"). */
const fileName = (name: string) =>
  name.includes("/") || name.includes("\\") || name === "." || name === ".."
    ? Effect.fail(new CliFailure({ message: `"${name}" isn't a file name: give just the name, like shot.png.` }))
    : Effect.succeed(name)

/** Uploads each file (POST /uploads): a path read from this machine, or base64 data under its name. */
export const upload = (inputs: ReadonlyArray<typeof FileInput.Type>) =>
  Effect.gen(function* () {
    const board = yield* McpBoard
    const local = yield* Effect.serviceOption(LocalFiles)
    const sent: UploadedFile[] = []
    for (const file of inputs) {
      if (file.path !== undefined) {
        if (Option.isNone(local)) {
          return yield* new CliFailure({ message: "A file by path works only with `cello mcp` on your machine; send it as data (base64) with its name." })
        }
        const read = yield* local.value.read(file.path)
        sent.push({ path: read.path, upload: yield* board.upload(read.path.split("/").pop()!, read.bytes) })
        continue
      }
      if (file.data === undefined || file.name === undefined) {
        return yield* new CliFailure({ message: "Each file needs path, or data (base64) and name." })
      }
      const name = yield* fileName(file.name)
      const data = file.data.replace(/=+$/, "")
      if (data === "") return yield* new CliFailure({ message: `${name}'s data is empty: send the file's bytes as base64.` })
      // Measured before decoding, so an oversized call never holds its bytes twice.
      const size = Math.floor((data.length * 3) / 4)
      if (size > MAX_ATTACHMENT_BYTES) return yield* new CliFailure({ message: tooBigText(name, size) })
      const decoded = Base64.decode(data + "=".repeat((4 - (data.length % 4)) % 4))
      if (Result.isFailure(decoded)) return yield* new CliFailure({ message: `${name}'s data isn't base64.` })
      // Its path is only a name for the board: a link in the markdown to "shot.png" finds it by that name.
      sent.push({ path: `/mcp/${name}`, upload: yield* board.upload(name, decoded.success) })
    }
    return sent
  })

/** A batch's reply: a line per item with its link, the failure, what never ran; an error when not all went in. */
const batchReply = (result: BatchResult): Reply => ({
  text: itemResultText({ ...result.items, done: result.items.done.map((d) => ({ ...d, summary: `${d.summary}  ${d.link}` })) }),
  data: { ...result.items },
  batch: result,
  ...(result.ok ? {} : { isError: true }),
})

/** A single write's reply: the CLI's line, then the link for replies. */
const linked = (text: string, data: Reply["data"], links: Record<string, string>, link: string): Reply => ({
  text: `${text}\n${replyLine(link)}`,
  data: { ...data, links },
})

const milestoneRef = (m: { readonly id: string; readonly name: string }, projectKey: string, created: boolean): WriteRef => ({
  kind: "milestone",
  id: m.id,
  projectKey,
  name: m.name,
  created,
})

/** task_archive and task_unarchive: the batch, each done one's line, its link. */
const archiving = (rpc: "archive" | "unarchive", keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { base, limits } = yield* callIds
    const outcome = yield* (yield* TaskActions)[rpc](commandIds.fromBase(base), { keys, limits })
    const verb = rpc === "archive" ? "Archived" : "Restored"
    const done = outcome.result.map(({ result: t }) => ({ key: t.key, title: t.title, summary: `${verb} ${t.key}` }))
    const board = yield* McpBoard
    return batchReply(batchResult(keys.map((k) => k.toUpperCase()), done, outcome, base, (k) => celloTaskLink(k, board.flavor), board.explain))
  })

/** A new task's line in a batch: its key, column and milestone; the title is the row's own. */
const createdSummary = (names: Parameters<typeof createdText>[0], task: Task) => {
  const milestone = nameOf(names.milestones, task.milestoneId, null)
  return `Created ${task.key} in ${nameOf(names.statuses, task.statusId)}${milestone === null ? "" : ` · ${milestone}`}`
}

/** What a capped read adds, so the reader knows there's more. */
const CUT_NOTE = "(Cut short here: open the link for all of it.)"

type Detail = Effect.Success<ReturnType<TaskActions["Service"]["get"]>>["detail"]

/** A task as a capped read answers it, and whether anything in it was cut. */
interface CappedDetail {
  readonly detail: Detail
  readonly truncated: boolean
}

/** A task as a capped read answers it: its description and each comment cut to the caps, and whether any was. */
const capped = (detail: Detail, caps: ReadCaps | undefined): CappedDetail => {
  if (caps === undefined) return { detail, truncated: false }
  const description = cut(detail.task.description, caps.description)
  const comments = detail.comments.map((c) => ({ ...c, body: cut(c.body, caps.comment) }))
  const truncated = description !== detail.task.description || comments.some((c, i) => c.body !== detail.comments[i]!.body)
  return { detail: { ...detail, task: { ...detail.task, description }, comments }, truncated }
}

// ── the tools ──────────────────────────────────────────────────────────────────────────────────

export const TOOLS: ReadonlyArray<CelloTool> = [
  tool(
    "cello_context",
    "read",
    "Start here: the project, its columns (hidden ones too), labels and open milestones, the source your changes are credited to, and recent activity.",
    { project },
    Effect.fn("cello_context")(function* (input) {
      const ctx = yield* (yield* CelloClient)["context"]({ project: yield* projectOf(input.project) })
      const links = yield* taskLinks(ctx.recent.flatMap((r) => r.taskKey ?? []))
      return { text: contextText(ctx, yield* now), data: { ...ctx, links } }
    }),
  ),
  tool(
    "cello_search",
    "read",
    "Search tasks (keys, titles, descriptions), comments, pages and docs, and project and label names. Each word matches the start of a word, " +
      "all of them required; a task key (CEL-15) gives that task, then everything that mentions it. Results come grouped by kind, best first.",
    {
      query: described(Schema.NonEmptyString, "Words to find, or a task key like CEL-15."),
      kinds: optional(Schema.Array(Schema.Literals(["task", "comment", "page", "project", "label"])), "Only these kinds."),
      limit: optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })), "Hits per kind, best first. Default 5."),
      project: optional(Schema.String, "A project key. Left out: the folder's project, else every project of Cello chat's workspace."),
    },
    Effect.fn("cello_search")(function* (input) {
      const board = yield* McpBoard
      const ref = input.project !== undefined ? { key: input.project } : board.project
      const where = ref !== null ? { project: ref } : board.workspaceId !== undefined ? { workspaceId: board.workspaceId } : yield* noProject
      const results = yield* (yield* CelloClient)["search.query"]({
        query: input.query,
        limit: input.limit ?? 5,
        ...where,
        ...(input.kinds?.length ? { kinds: kindsOf(input.kinds.join(",")) } : {}),
      })
      const scope = input.project !== undefined ? input.project.toUpperCase() : ref === null ? "any project" : "this project"
      const keys = [...(results.jump?.taskKey ? [results.jump.taskKey] : []), ...results.groups.flatMap((g) => g.hits.flatMap((h) => h.taskKey ?? []))]
      return { text: searchText(results, { now: yield* now, scope }), data: { ...results, links: yield* taskLinks(keys) } }
    }),
  ),
  tool(
    "cello_related",
    "read",
    "What is linked to a task: its parent and subtasks, the tasks that name it and the ones it names, and its pages. Run it before you plan or build. " +
      "depth 2 adds what those are linked to. Archived tasks are left out.",
    { key, depth: optional(Schema.Literals([1, 2]), "1 (default): what links to the task directly; 2 adds what those link to.") },
    Effect.fn("cello_related")(function* (input) {
      const graph = yield* (yield* CelloClient)["task.related"]({ key: input.key, depth: input.depth ?? 1 })
      const links: Record<string, string> = yield* taskLinks(graph.nodes.flatMap((n) => n.key ?? []))
      for (const n of graph.nodes) if (n.slug && n.projectKey) links[n.slug] = (yield* pageLinks(n.projectKey, n.slug)).link
      return { text: relatedText(graph), data: { ...graph, links } }
    }),
  ),
  tool(
    "task_list",
    "read",
    "Tasks in a project: the columns of kind Not started and Active, unless column picks another.",
    {
      project,
      column: optional(Schema.String, "Only this column, by name (e.g. Backlog, Done)."),
      label: optional(Schema.String, "Only tasks with this label."),
      milestone: optional(Schema.String, "Only tasks in this milestone, by name; none for tasks without one."),
      priority: optional(PRIORITIES, "Only tasks with this priority."),
      limit: optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })), "At most this many tasks. Default: all of them (25 in Cello chat)."),
    },
    Effect.fn("task_list")(function* (input) {
      const ref = yield* projectOf(input.project)
      const limit = input.limit ?? (yield* McpBoard).readCaps?.tasks
      const { list, tasks, total, truncated } = yield* (yield* TaskActions).list({
        project: ref,
        ...(input.column === undefined ? {} : { column: input.column }),
        ...(input.label === undefined ? {} : { label: input.label }),
        ...(input.milestone === undefined ? {} : { milestone: input.milestone }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(limit === undefined ? {} : { limit }),
      }).pipe(namesFailure())
      const text = taskListText(list, tasks, { status: input.column, milestone: input.milestone })
      return {
        text: truncated ? `${text}\n(${tasks.length} of ${total})` : text,
        data: { ...list, tasks, total, truncated, links: yield* taskLinks(tasks.map((t) => t.key)) },
      }
    }),
  ),
  tool(
    "task_get",
    "read",
    "One task in full: description, labels, milestone, pages, comments (with the ids task_react takes) and its history. Pass version from here to task_update.",
    { key },
    Effect.fn("task_get")(function* (input) {
      const board = yield* McpBoard
      const { detail, truncated } = capped((yield* (yield* TaskActions).get(input.key)).detail, board.readCaps)
      const files = new Map(detail.comments.flatMap((c) => (c.attachments ?? []).map((a) => [a.id, `${board.httpUrl}/attachments/${a.id}`] as const)))
      const links = yield* taskLinks([detail.task.key])
      for (const d of detail.documents) if (d.projectId === detail.project.id) links[d.slug] = (yield* pageLinks(detail.project.key, d.slug)).link
      const text = taskDetailText(detail, yield* now, { httpUrl: board.httpUrl, files })
      return linked(truncated ? `${text}\n${CUT_NOTE}` : text, truncated ? { ...detail, truncated } : detail, links, links[detail.task.key]!)
    }),
  ),
  tool(
    "task_create",
    "write",
    "Create tasks in one project, every task of one request in one call. Each goes to the first Backlog column unless column names another. " +
      "Stops at the first that fails and reports done, failed and not run.",
    TASK_INPUTS.task_create.fields,
    Effect.fn("task_create")(function* (input) {
      const { base, limits } = yield* callIds
      const ref = yield* projectOf(input.project)
      const outcome = yield* (yield* TaskActions).create(commandIds.fromBase(base), { project: ref, items: input.items, limits }).pipe(namesFailure())
      const done = outcome.result.map(({ result: t }) => ({ key: t.key, title: t.title, summary: createdSummary(outcome.context, t) }))
      const board = yield* McpBoard
      return batchReply(batchResult(input.items.map((i) => i.title), done, outcome, base, (k) => celloTaskLink(k, board.flavor), board.explain))
    }),
  ),
  tool(
    "task_update",
    "write",
    "Change tasks: title, description, priority, due date, parent, labels, milestone, column or place; one item per task, every task of one request " +
      "in one call. Give each item the version task_get showed, so a change someone made since is refused. Stops at the first that fails.",
    TASK_INPUTS.task_update.fields,
    Effect.fn("task_update")(function* (input) {
      const items: ChangeItem[] = input.items.map(({ version: _, ...item }) => item)
      const expect = Object.fromEntries(input.items.flatMap((i) => (i.version === undefined ? [] : [[i.key, i.version]])))
      const { base, limits } = yield* callIds
      const outcome = yield* (yield* TaskActions).change(commandIds.fromBase(base), { items, expect, limits }).pipe(namesFailure(true))
      const done = outcome.result.map((changed, i) => ({ key: changed.detail.task.key, title: changed.detail.task.title, ...changeSummary(items[i]!, changed) }))
      const board = yield* McpBoard
      return batchReply(batchResult(items.map((i) => i.key.toUpperCase()), done, outcome, base, (k) => celloTaskLink(k, board.flavor), board.explain))
    }),
    (input) => {
      const changes = ({ key: _, version: __, ...item }: (typeof input.items)[number]) => Object.values(item).filter((v) => !(Array.isArray(v) && v.length === 0))
      return input.items.some((item) => changes(item).length === 0) ? "Each item changes something besides its key." : null
    },
  ),
  tool(
    "task_comment",
    "write",
    "Add a markdown comment to a task: progress, a question, an answer. Images in files show under it as thumbnails.",
    TASK_INPUTS.task_comment.fields,
    Effect.fn("task_comment")(function* (input) {
      const actions = yield* TaskActions
      const board = yield* McpBoard
      const { base, limits } = yield* callIds
      const result = (key: string, done: Parameters<typeof batchResult>[1], outcome: Parameters<typeof batchResult>[2]) =>
        batchResult([key], done, outcome, base, (k) => celloTaskLink(k, board.flavor), board.explain)
      // Stop before anything was sent: nothing ran.
      const stopped = () => limits.signal?.aborted === true ? batchReply(result(input.key.toUpperCase(), [], { used: [], committed: [], failed: null })) : null
      // The key first, so a bad one fails before any file goes up.
      if (input.files?.length) yield* actions.get(input.key)
      const before = stopped()
      if (before !== null) return before
      const sent = yield* upload(input.files ?? [])
      const outcome = yield* actions.comment(commandIds.fromBase(base), { key: input.key, body: input.body ?? "", files: sent, limits })
      const { task } = outcome
      const done = outcome.result === null ? [] : [{ key: task.key, title: task.title, summary: `Commented on ${task.key}` }]
      const batch = result(task.key, done, outcome)
      // Failed or stopped, with the ids it used: one whose answer was lost may have gone in.
      if (!batch.ok) return batchReply(batch)
      const link = yield* taskLink(task.key)
      return { ...linked(commentedText(task.key, sent.length), outcome.result ?? {}, { [task.key]: link }, link), batch }
    }),
    (input) => (!input.body?.trim() && !input.files?.length ? "Say something: give body, files, or both." : null),
  ),
  tool(
    "task_react",
    "write",
    "React to a comment with an emoji: a quick answer that needs no words (👍 to a \"go ahead\"). Once per emoji; remove takes it back.",
    {
      key,
      comment: described(Schema.NonEmptyString, "The comment's id (task_get shows it), or last: the newest comment you didn't write, else the newest."),
      emoji: described(Schema.NonEmptyString, "One emoji, e.g. 👍 ✅ 👀 ❤️ 🎉."),
      remove: optional(Schema.Boolean, "Take your reaction with that emoji back instead."),
    },
    Effect.fn("task_react")(function* (input) {
      const remove = input.remove ?? false
      const { written, detail, target } = yield* reactToComment(yield* CelloClient, { ...input, remove, source: (yield* McpBoard).source }, HINTS, yield* writeIds)
      const link = yield* taskLink(detail.task.key)
      return linked(reactedText(detail, target, cleanReaction(input.emoji), remove, written.seq !== null), written, { [detail.task.key]: link }, link)
    }),
  ),
  tool(
    "task_archive",
    "destructive",
    "Archive tasks: they leave the board and lists, and task_unarchive brings them back. Stops at the first that fails.",
    TASK_INPUTS.task_archive.fields,
    Effect.fn("task_archive")((input) => archiving("archive", input.keys)),
  ),
  tool(
    "task_unarchive",
    "write",
    "Bring archived tasks back to the board, in the column they left. Stops at the first that fails.",
    { keys: batch(key) },
    Effect.fn("task_unarchive")((input) => archiving("unarchive", input.keys)),
  ),
  tool(
    "comment_update",
    "write",
    "Replace the text of one of your comments on a task. Only your own: another's is refused.",
    {
      key,
      comment: described(Schema.NonEmptyString, "The comment's id (task_get shows it), or last: your newest comment."),
      body: described(Schema.NonEmptyString, "The new text, in markdown."),
    },
    Effect.fn("comment_update")(function* (input) {
      const { written, detail } = yield* editComment(yield* CelloClient, { ...input, source: (yield* McpBoard).source }, HINTS, yield* writeIds)
      const link = yield* taskLink(detail.task.key)
      return linked(commentEditedText(detail.task.key, written), written, { [detail.task.key]: link }, link)
    }),
  ),
  tool(
    "comment_delete",
    "destructive",
    "Delete one of your comments on a task. Only your own: another's is refused.",
    { key, comment: described(Schema.NonEmptyString, "The comment's id (task_get shows it), or last: your newest comment.") },
    Effect.fn("comment_delete")(function* (input) {
      const { written, detail } = yield* deleteComment(yield* CelloClient, { ...input, source: (yield* McpBoard).source }, HINTS, yield* writeIds)
      const link = yield* taskLink(detail.task.key)
      return linked(commentDeletedText(detail.task.key, written.result), written, { [detail.task.key]: link }, link)
    }),
  ),
  tool(
    "activity_list",
    "read",
    "What happened in the project, newest first: tasks, comments, pages, milestones and columns, and who did it. One person's quick run of changes to a task is one row.",
    {
      project,
      limit: optional(Schema.Int, "How many changes to read, 1 to 200. Default: 50."),
      before: optional(Schema.Number, "The next, older page: the number the last page's More: line gave."),
    },
    Effect.fn("activity_list")(function* (input) {
      const { activity, board } = yield* activityOf(yield* CelloClient, yield* projectOf(input.project), input)
      const text = activityText(activity, board, yield* now, (next) => `More: activity_list with before ${next}`)
      return { text, data: { ...activity, links: yield* taskLinks(activityTaskKeys(activity, board)) } }
    }),
  ),
  tool(
    "label_list",
    "read",
    "The project's labels: each one's colour and how many of its tasks carry it, under its group, then the archived ones.",
    { project },
    Effect.fn("label_list")(function* (input) {
      const list = yield* (yield* CelloClient)["label.list"]({ project: yield* projectOf(input.project) })
      return { text: labelListText(list), data: { ...list, links: {} } }
    }),
  ),
  tool(
    "label_save",
    "write",
    "Make a label, or change the one with that name (any case; an archived one stays archived, as there's no unarchive): its colour, name or group. " +
      "Put labels on tasks with task_update.",
    {
      project,
      name: described(Schema.NonEmptyString, "The label's name."),
      color: optional(Schema.String, "A colour like #3B82F6. A new label without one gets one picked from its name."),
      group: optional(Schema.Literals(LABEL_GROUPS), "What the label says about a task."),
      rename: optional(Schema.NonEmptyString, "A new name for an existing label."),
    },
    Effect.fn("label_save")(function* (input) {
      const client = yield* CelloClient
      const ref = yield* projectOf(input.project)
      const fields = { color: input.color, group: input.group }
      const ids = yield* writeIds
      if (input.rename !== undefined || (yield* findLabel(client, ref, input.name)) !== undefined) {
        const written = yield* updateLabel(client, ref, input.name, { ...fields, rename: input.rename }, HINTS, ids)
        return { text: labelUpdatedText(written, { color: input.color !== undefined, group: input.group }), data: { ...written, links: {} } }
      }
      const written = yield* createLabel(client, ref, input.name, fields, HINTS, ids)
      return { text: `Created label ${labelLine(written.result, input.group !== undefined)}`, data: { ...written, links: {} } }
    }),
  ),
  tool(
    "label_archive",
    "destructive",
    "Archive a label: it leaves cards, pickers and context, and can't be added to tasks any more. Tasks keep the link underneath; its name stays taken.",
    { project, name: described(Schema.NonEmptyString, "The label's name; any case.") },
    Effect.fn("label_archive")(function* (input) {
      const { written, tasks, projectKey } = yield* archiveLabel(yield* CelloClient, yield* projectOf(input.project), input.name, HINTS, yield* writeIds)
      return { text: labelArchivedText(written, tasks, projectKey), data: { ...written, links: {} } }
    }),
  ),
  tool(
    "milestone_list",
    "read",
    "The project's milestones in order: each open or closed, how far along, its target date and goal. With name: that milestone and its tasks.",
    { project, name: optional(Schema.NonEmptyString, "One milestone, by name: its goal, date, progress and tasks.") },
    Effect.fn("milestone_list")(function* (input) {
      const client = yield* CelloClient
      const ref = yield* projectOf(input.project)
      if (input.name === undefined) {
        const list = yield* client["milestone.list"]({ project: ref })
        return { text: milestoneListText(list, yield* now), data: { ...list, links: {} } }
      }
      const detail = yield* client["milestone.get"]({ project: ref, name: input.name })
      return { text: milestoneShowText(detail, yield* now), data: { ...detail, links: yield* taskLinks(detail.tasks.map((t) => t.key)) } }
    }),
  ),
  tool(
    "milestone_save",
    "write",
    "Make a milestone (last in the project's order), or change the one with that name: rename it, set its goal or target date, or move it before or after another.",
    {
      project,
      name: described(Schema.NonEmptyString, "The milestone's name; any case."),
      rename: optional(Schema.NonEmptyString, "A new name for an existing milestone."),
      goal: optional(Schema.String, "What it's for, in one line (markdown)."),
      due: optional(Schema.NullOr(Day), "Its target date, YYYY-MM-DD; null clears it."),
      before: optional(Schema.NonEmptyString, "Move it right before this milestone."),
      after: optional(Schema.NonEmptyString, "Move it right after this milestone."),
    },
    Effect.fn("milestone_save")(function* (input) {
      const client = yield* CelloClient
      const ref = yield* projectOf(input.project)
      const projectKey = yield* projectKeyOf(ref)
      const moves = input.rename !== undefined || input.before !== undefined || input.after !== undefined
      const ids = yield* writeIds
      if (moves || (yield* findMilestoneNamed(client, ref, input.name)) !== undefined) {
        const written = yield* editMilestone(client, ref, input.name, input, ids)
        return { text: milestoneEditedText(written), data: { ...written, links: {} }, ref: milestoneRef(written.result, projectKey, false) }
      }
      const written = yield* createMilestone(client, ref, input.name, input, ids)
      return { text: `Created milestone ${milestoneLine(written.result)}`, data: { ...written, links: {} }, ref: milestoneRef(written.result, projectKey, true) }
    }),
  ),
  tool(
    "milestone_close",
    "write",
    "Close a milestone when its work is done (its tasks stay in it), or reopen a closed one.",
    { project, name: described(Schema.NonEmptyString, "The milestone's name; any case."), reopen: optional(Schema.Boolean, "Reopen it instead.") },
    Effect.fn("milestone_close")(function* (input) {
      const closing = input.reopen !== true
      const ref = yield* projectOf(input.project)
      const projectKey = yield* projectKeyOf(ref)
      const { written, progress } = yield* setMilestoneState(yield* CelloClient, ref, input.name, closing, yield* writeIds)
      return { text: milestoneStateText(written, closing, progress), data: { ...written, links: {} }, ref: milestoneRef(written.result, projectKey, false) }
    }),
  ),
  tool(
    "column_save",
    "write",
    "Make a board column (Active and last, unless category, before or after say otherwise), or change the one with that name: rename, recolour, " +
      "change its kind, hide or show it, or move it. Columns are the workspace's, so its projects share them.",
    {
      project,
      name: described(Schema.NonEmptyString, "The column's name; any case."),
      rename: optional(Schema.NonEmptyString, "A new name for an existing column."),
      color: optional(Schema.String, "A colour like #3B82F6. A new column without one gets one picked from its name."),
      category: optional(Schema.Literals(STATUS_KINDS), "Its kind: where tasks in it count as not started, active, done or canceled."),
      hidden: optional(Schema.Boolean, "Hide it from the board (false shows it); its tasks stay in it."),
      before: optional(Schema.NonEmptyString, "Put it right before (left of) this column."),
      after: optional(Schema.NonEmptyString, "Put it right after (right of) this column."),
    },
    Effect.fn("column_save")(function* (input) {
      const client = yield* CelloClient
      const scope = yield* columnScopeOf(input.project)
      const ids = yield* writeIds
      if (input.rename !== undefined || (yield* findColumn(client, scope, input.name)) !== undefined) {
        const written = yield* editColumn(client, scope, input.name, input, HINTS, ids)
        return { text: columnEditedText(written), data: { ...written, links: {} } }
      }
      const written = yield* createColumn(client, scope, input.name, input, ids)
      return { text: columnCreatedText(written), data: { ...written, links: {} } }
    }),
  ),
  tool(
    "column_delete",
    "destructive",
    "Delete a board column. One with tasks needs moveTo: its tasks, in every project on the board (archived ones too), go to the end of that column first. " +
      "The last column, and the last Done one, stay.",
    {
      project,
      name: described(Schema.NonEmptyString, "The column's name; any case."),
      moveTo: optional(Schema.NonEmptyString, "The column its tasks go to. Needed when it has tasks."),
    },
    Effect.fn("column_delete")(function* (input) {
      const { written, movedTo } = yield* deleteColumn(yield* CelloClient, yield* columnScopeOf(input.project), input.name, input.moveTo, HINTS, yield* writeIds)
      return { text: columnDeletedText(written, movedTo), data: { ...written, links: {} } }
    }),
  ),
  tool(
    "project_save",
    "write",
    "Make a project with no repository (leave project out), or change the one project names: its name, colour or description.",
    {
      project: optional(Schema.NonEmptyString, "The project to change, by key. Left out: make a new one."),
      name: optional(Schema.NonEmptyString, "Its name; needed to make one. Changing it keeps the key."),
      key: optional(Schema.NonEmptyString, "A new project's task key: 2 to 10 letters or digits, starting with a letter. Default: one made from the name."),
      color: optional(Schema.String, "A colour like #3B82F6."),
      description: optional(Schema.String, "What the project is, in a line or two."),
      workspace: optional(Schema.NonEmptyString, "The workspace to put a new project in, by name. Default: the first one."),
    },
    Effect.fn("project_save")(function* (input) {
      const client = yield* CelloClient
      const ids = yield* writeIds
      if (input.project !== undefined) {
        const written = yield* editProject(client, { key: input.project }, input, HINTS, ids)
        return { text: projectEditedText(written), data: { ...written, links: {} } }
      }
      const written = yield* createProject(client, { ...input, name: input.name! }, ids)
      return { text: projectCreatedText(written.result), data: { ...written, links: {} } }
    }),
    (input) => {
      if (input.project === undefined) return input.name === undefined ? "Give name to make a project, or project to change one." : null
      if (input.key !== undefined || input.workspace !== undefined) return "key and workspace are a new project's: leave project out to make one."
      const changes = input.name !== undefined || input.color !== undefined || input.description !== undefined
      return changes ? null : `Say what to change: ${HINTS.projectEdit}.`
    },
  ),
  tool(
    "workspace_save",
    "write",
    "Make a workspace: projects in it share their columns. A name another workspace has is refused. Put a project in it with project_save.",
    { name: described(Schema.NonEmptyString, "The workspace's name.") },
    Effect.fn("workspace_save")(function* (input) {
      const written = yield* createWorkspace(yield* CelloClient, input.name, yield* writeIds)
      return { text: workspaceCreatedText(written.result), data: { ...written, links: {} } }
    }),
  ),
  tool(
    "doc_list",
    "read",
    "The project's docs, specs and pages, newest first. With slug: that page's versions, newest first (doc_get's version reads one).",
    { project, kind: Schema.optionalKey(DocumentKind), slug: optional(Schema.NonEmptyString, "One page, by slug: its versions.") },
    Effect.fn("doc_list")(function* (input) {
      if (input.slug !== undefined) {
        const ref = yield* projectOf(input.project)
        const { doc, versions } = yield* docHistory(yield* CelloClient, ref, input.slug)
        const { link } = yield* pageLinks(yield* projectKeyOf(ref), doc.slug)
        return { text: docHistoryText(versions, yield* now), data: { versions, links: { [doc.slug]: link } } }
      }
      const result = yield* (yield* CelloClient)["document.list"]({ project: yield* projectOf(input.project), ...(input.kind ? { kind: input.kind } : {}) })
      const links: Record<string, string> = {}
      for (const d of result.documents) links[d.slug] = (yield* pageLinks(result.project.key, d.slug)).link
      return { text: docListText(result, input.kind, yield* now), data: { ...result, links } }
    }),
  ),
  tool(
    "doc_get",
    "read",
    "A page's markdown, to read it back or continue from it; version picks an older one.",
    { project, slug: described(Schema.NonEmptyString, "The page's slug, e.g. billing-audit."), version: optional(Schema.Int, "An older version, by number.") },
    Effect.fn("doc_get")(function* (input) {
      const ref = yield* projectOf(input.project)
      const client = yield* CelloClient
      const doc = yield* client["document.get"]({ project: ref, slug: input.slug, ...(input.version === undefined ? {} : { version: input.version }) })
      const { url, link } = yield* pageLinks(yield* projectKeyOf(ref), doc.slug)
      const max = (yield* McpBoard).readCaps?.doc
      const body = max === undefined ? doc.body : cut(doc.body, max)
      const truncated = body !== doc.body
      return { text: truncated ? `${body}\n\n${CUT_NOTE}` : body, data: { ...doc, body, ...(truncated ? { truncated } : {}), url, link, links: { [doc.slug]: link } } }
    }),
  ),
  tool(
    "doc_publish",
    "write",
    "Publish markdown as a page in Cello (a report, plan or summary), or a new version of the page with that slug. " +
      "Images and videos the markdown links to go in files, under the names the links use.",
    {
      project,
      body: described(Schema.NonEmptyString, "The page's markdown."),
      title: optional(Schema.String, "Default: the frontmatter title:, else the first # heading."),
      slug: optional(Schema.String, "The page's slug (its URL); publishing to it again updates it. Default: one from the title."),
      kind: Schema.optionalKey(DocumentKind),
      summary: optional(Schema.String, "Default: the frontmatter summary:, else the first paragraph."),
      tasks: optional(names, "Task keys to link the page to, e.g. CEL-12."),
      files,
    },
    Effect.fn("doc_publish")(function* (input) {
      const client = yield* CelloClient
      const ref = yield* projectOf(input.project)
      const projectKey = yield* projectKeyOf(ref)
      const sent = yield* upload(input.files ?? [])
      const written = yield* client["document.publish"]({
        commandId: yield* (yield* writeIds)("document.publish"),
        project: ref,
        body: input.body,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.slug === undefined ? {} : { slug: input.slug }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        ...(input.tasks?.length ? { taskKeys: input.tasks } : {}),
        ...(sent.length ? { files: sent } : {}),
      })
      const { url, link } = yield* pageLinks(projectKey, written.result.slug)
      return {
        text: publishedText(written, url, link, sent.length),
        data: { ...written, url, link, links: { [written.result.slug]: link } },
        // Version 1: this publish made the page; a later one updated a page that was there.
        ref: { kind: "doc", projectKey, slug: written.result.slug, name: written.result.title, created: written.result.version === 1 },
      }
    }),
  ),
  tool(
    "doc_archive",
    "destructive",
    "Hide a page from the Docs tab; its link keeps working, and publishing it again brings it back.",
    { project, slug: described(Schema.NonEmptyString, "The page's slug, e.g. billing-audit.") },
    Effect.fn("doc_archive")(function* (input) {
      const client = yield* CelloClient
      const ref = yield* projectOf(input.project)
      const projectKey = yield* projectKeyOf(ref)
      const written = yield* client["document.archive"]({ commandId: yield* (yield* writeIds)("document.archive"), project: ref, slug: input.slug })
      const { link } = yield* pageLinks(projectKey, written.result.slug)
      return linked(archivedDocText(written.result), written, { [written.result.slug]: link }, link)
    }),
  ),
]
