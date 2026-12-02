// Every RPC. Writes carry a client-made commandId and return { result, seq }.
import * as Context from "effect/Context"
import * as Schema from "effect/Schema"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as RpcMiddleware from "effect/rpc/RpcMiddleware"
import { Backup } from "./backups.ts"
import { BuildPage, ServerBuild } from "./build.ts"
import {
  Comment,
  Document,
  DocumentKind,
  DocumentSummary,
  DocumentVersion,
  DueDate,
  Id,
  Label,
  LabelGroup,
  Milestone,
  Priority,
  Project,
  ProjectRef,
  Scope,
  Snapshot,
  Status,
  STATUS_KINDS,
  Task,
  Workspace,
} from "./entities.ts"
import { Invalid, KeyTaken, NotFound, SnapshotRequired, VersionConflict } from "./errors.ts"
import { StreamedEvent } from "./events.ts"
import { TaskGraph } from "./links.ts"
import { SearchKind, SearchResults } from "./search.ts"
import { ActivityPage, DocumentList, LabelList, MilestoneDetail, MilestoneList, ProjectContext, TaskDetail, TaskHistory, TaskList, TaskTimeline } from "./views.ts"

/**
 * Who is calling, resolved by the server from the request's `x-cello-source` header (CEL-232): the human
 * (`source` null) for the board and any request without one, else the actor named for the tool that ran
 * the CLI ("Claude Code · T3 Code", "Codex", "CLI"). Nothing per conversation is kept.
 */
export class Caller extends Context.Service<Caller, {
  readonly actorId: string
  /** The source's name, for a CLI change; null for the human on the board. */
  readonly source: string | null
}>()("cello/Caller") {}

export class CallerMiddleware extends RpcMiddleware.Service<CallerMiddleware, {
  provides: Caller
}>()("cello/CallerMiddleware", { requiredForClient: true }) {}

/** Sent by the CLI on every request: the tool that ran it, as @cello/domain/origin's `sourceOf` names it. */
export const SOURCE_HEADER = "x-cello-source"

const commandId = Schema.String
const write = <S extends Schema.Top>(result: S) => Schema.Struct({ result, seq: Schema.NullOr(Schema.Number) })
const neighbors = { before: Schema.optionalKey(Schema.NullOr(Id)), after: Schema.optionalKey(Schema.NullOr(Id)) }

/**
 * A file the CLI sends with a page or a comment (CEL-237): its absolute path on the CLI's machine, which gives its
 * name, its type and the links that point at it, and the upload holding its bytes (POST /uploads?name=<file>
 * answers `{ id }`), since the board may run on another machine.
 */
export const UploadedFile = Schema.Struct({ path: Schema.String, upload: Schema.String })
export type UploadedFile = typeof UploadedFile.Type

/** A comment's file: an uploaded file and its caption. */
export const EvidenceFile = Schema.Struct({ ...UploadedFile.fields, caption: Schema.optionalKey(Schema.String) })
export type EvidenceFile = typeof EvidenceFile.Type
export const CelloRpcs = RpcGroup.make(
  // No scope: the first non-archived workspace by position. Every snapshot lists all non-archived workspaces.
  Rpc.make("snapshot.get", { payload: { scope: Schema.optionalKey(Scope) }, success: Snapshot, error: NotFound }),
  // An event this build can't read (a newer server's, CEL-131) arrives as `unreadable` instead of
  // failing the stream; the server sends exactly the events it always did.
  Rpc.make("events.subscribe", {
    payload: { scope: Scope, afterSeq: Schema.Number },
    success: StreamedEvent,
    error: SnapshotRequired,
    stream: true,
  }),

  Rpc.make("workspace.create", { payload: { commandId, name: Schema.String }, success: write(Workspace), error: Invalid }),
  Rpc.make("workspace.update", {
    payload: { commandId, id: Id, name: Schema.optionalKey(Schema.String) },
    success: write(Workspace),
    error: Schema.Union([NotFound, Invalid]),
  }),

  Rpc.make("project.create", {
    payload: {
      commandId,
      workspaceId: Id,
      name: Schema.String,
      /** Without one, the server picks a free key made from the name. */
      key: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      repoPath: Schema.optionalKey(Schema.String),
    },
    success: write(Project),
    error: Schema.Union([NotFound, Invalid, KeyTaken]),
  }),
  Rpc.make("project.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
    },
    success: write(Project),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("project.archive", { payload: { commandId, id: Id }, success: write(Project), error: Schema.Union([NotFound, Invalid]) }),

  // Columns are custom (CEL-234). A new one is Active unless `category` says otherwise; without neighbors it
  // goes last. Live names are unique in the workspace, ignoring case. Refusals are Invalid naming the field.
  Rpc.make("status.create", {
    payload: {
      commandId,
      workspaceId: Id,
      name: Schema.String,
      color: Schema.String,
      category: Schema.optionalKey(Schema.Literals(STATUS_KINDS)),
      hidden: Schema.optionalKey(Schema.Boolean),
      ...neighbors,
    },
    success: write(Status),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("status.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      category: Schema.optionalKey(Schema.Literals(STATUS_KINDS)),
      hidden: Schema.optionalKey(Schema.Boolean),
      ...neighbors,
    },
    success: write(Status),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // Soft delete: the column keeps its row (history names it) with `deletedAt` set. Its tasks, in every project
  // and archived ones too, move to the end of `moveTo` first, one task.moved each. An empty column needs no
  // target; one with tasks and no target is refused (Invalid, field moveTo). The last live column and the last
  // live Done column can't be deleted (Invalid, field id).
  Rpc.make("status.delete", {
    payload: { commandId, id: Id, moveTo: Schema.optionalKey(Id) },
    success: write(Status),
    error: Schema.Union([NotFound, Invalid]),
  }),

  // A label is made in one project (CEL-80); its name must be free there, in any case, archived labels included.
  Rpc.make("label.create", {
    payload: { commandId, projectId: Id, name: Schema.String, color: Schema.String, group: Schema.optionalKey(LabelGroup) },
    success: write(Label),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("label.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      group: Schema.optionalKey(LabelGroup),
    },
    success: write(Label),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // Archiving hides a label everywhere (cards, pickers, `cello context`) and it can't be added to a task any more;
  // tasks keep the link, so their history still names it. Its name stays taken.
  Rpc.make("label.archive", { payload: { commandId, id: Id }, success: write(Label), error: Schema.Union([NotFound, Invalid]) }),

  // Milestones (CEL-113): one project's goals, in the order the human sets. A name must be free in the
  // project, in any case; a new one goes last. `before`/`after` are neighbor milestone ids to move it
  // between. Anyone may close and reopen one.
  Rpc.make("milestone.create", {
    payload: {
      commandId,
      projectId: Id,
      name: Schema.String,
      goal: Schema.optionalKey(Schema.String),
      targetDate: Schema.optionalKey(Schema.NullOr(DueDate)),
    },
    success: write(Milestone),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("milestone.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      goal: Schema.optionalKey(Schema.String),
      targetDate: Schema.optionalKey(Schema.NullOr(DueDate)),
      ...neighbors,
    },
    success: write(Milestone),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("milestone.close", { payload: { commandId, id: Id }, success: write(Milestone), error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("milestone.reopen", { payload: { commandId, id: Id }, success: write(Milestone), error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("milestone.list", { payload: { project: ProjectRef }, success: MilestoneList, error: Schema.Union([NotFound, Invalid]) }),
  // One milestone by name (any case), with its tasks.
  Rpc.make("milestone.get", { payload: { project: ProjectRef, name: Schema.String }, success: MilestoneDetail, error: Schema.Union([NotFound, Invalid]) }),

  Rpc.make("task.create", {
    payload: {
      commandId,
      projectId: Id,
      title: Schema.String,
      description: Schema.optionalKey(Schema.String),
      statusId: Schema.optionalKey(Id),
      priority: Schema.optionalKey(Priority),
      labelIds: Schema.optionalKey(Schema.Array(Id)),
      /** An open milestone of the same project (CEL-113). */
      milestoneId: Schema.optionalKey(Schema.NullOr(Id)),
      dueDate: Schema.optionalKey(Schema.NullOr(DueDate)),
      parentId: Schema.optionalKey(Schema.NullOr(Id)),
      ...neighbors,
    },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("task.update", {
    payload: {
      commandId,
      id: Id,
      expectedVersion: Schema.Number,
      title: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      priority: Schema.optionalKey(Priority),
      dueDate: Schema.optionalKey(Schema.NullOr(DueDate)),
      parentId: Schema.optionalKey(Schema.NullOr(Id)),
    },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, VersionConflict]),
  }),
  // Anyone moves a task to any status: the column is its only state.
  Rpc.make("task.move", {
    payload: { commandId, id: Id, expectedVersion: Schema.optionalKey(Schema.Number), statusId: Id, ...neighbors },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, VersionConflict]),
  }),
  // `expectedVersion` (CEL-153): as task.move's. A server older than it drops the field and doesn't check.
  Rpc.make("task.setLabels", {
    payload: { commandId, id: Id, expectedVersion: Schema.optionalKey(Schema.Number), add: Schema.Array(Id), remove: Schema.Array(Id) },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, VersionConflict]),
  }),
  // At most one milestone per task (CEL-113); null takes it out. Only an open milestone of the task's
  // own project.
  Rpc.make("task.setMilestone", {
    payload: { commandId, id: Id, expectedVersion: Schema.optionalKey(Schema.Number), milestoneId: Schema.NullOr(Id) },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, VersionConflict]),
  }),
  Rpc.make("task.archive", { payload: { commandId, id: Id }, success: write(Task), error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("task.unarchive", { payload: { commandId, id: Id }, success: write(Task), error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("task.history", { payload: { id: Id }, success: TaskHistory, error: NotFound }),
  // The builds that name the task (CEL-160): what the comment thread shows between comments. Read-only.
  Rpc.make("task.timeline", { payload: { id: Id }, success: TaskTimeline, error: NotFound }),

  // For the CLI. Tasks are named by key ("CEL-3"); projects by key or repository folder.
  Rpc.make("context", { payload: { project: ProjectRef }, success: ProjectContext, error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("task.list", {
    payload: {
      project: ProjectRef,
      status: Schema.optionalKey(Schema.String),
      label: Schema.optionalKey(Schema.String),
      /** A milestone by name (any case), or "none" for tasks without one (CEL-113). */
      milestone: Schema.optionalKey(Schema.String),
    },
    success: TaskList,
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("task.get", { payload: { key: Schema.String }, success: TaskDetail, error: NotFound }),
  // The project's labels, archived ones too, with how many of its tasks carry each.
  Rpc.make("label.list", { payload: { project: ProjectRef }, success: LabelList, error: Schema.Union([NotFound, Invalid]) }),
  // A project's activity (CEL-45), newest first, a page at a time: `before` is the previous page's `next`
  // (a seq); `limit` (events) defaults to 50, at most 200; `actorIds` keeps only those actors' changes.
  Rpc.make("activity.list", {
    payload: {
      project: ProjectRef,
      before: Schema.optionalKey(Schema.Number),
      limit: Schema.optionalKey(Schema.Number),
      actorIds: Schema.optionalKey(Schema.Array(Id)),
    },
    success: ActivityPage,
    error: Schema.Union([NotFound, Invalid]),
  }),
  // Documents (docs, specs, pages). `document.publish` creates a page or saves a new version of one:
  // the same slug, else the same source file, updates it. `files` are the CLI's uploads (UploadedFile: each
  // file's path on the CLI's machine and the upload holding its bytes), copied into the data folder; links in
  // the body that point at those paths are rewritten to `/attachments/<id>`. Republishing what's already there
  // changes nothing (seq null).
  Rpc.make("document.publish", {
    payload: {
      commandId,
      project: ProjectRef,
      body: Schema.String,
      /** Default: the document's kind, or "page" for a new one. */
      kind: Schema.optionalKey(DocumentKind),
      slug: Schema.optionalKey(Schema.String),
      /** Default: the frontmatter `title:`, the first `# heading`, or the source file's name. */
      title: Schema.optionalKey(Schema.String),
      /** Default: the frontmatter `summary:`, else the first paragraph. */
      summary: Schema.optionalKey(Schema.String),
      /** The markdown file's absolute path: republishing it updates the same page; relative links resolve from it. */
      sourcePath: Schema.optionalKey(Schema.String),
      /** Tasks to link the document to ("CEL-12"); links are only ever added. */
      taskKeys: Schema.optionalKey(Schema.Array(Schema.String)),
      files: Schema.optionalKey(Schema.Array(UploadedFile)),
    },
    success: write(Document),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // The latest version, or an older one (its kind, title, summary and body, and its number in `version`).
  Rpc.make("document.get", {
    payload: { project: ProjectRef, slug: Schema.String, version: Schema.optionalKey(Schema.Number) },
    success: Document,
    error: Schema.Union([NotFound, Invalid]),
  }),
  // A project's documents that aren't archived, newest first.
  Rpc.make("document.list", {
    payload: { project: ProjectRef, kind: Schema.optionalKey(DocumentKind) },
    success: DocumentList,
    error: Schema.Union([NotFound, Invalid]),
  }),
  // Every version of a document, newest first.
  Rpc.make("document.history", { payload: { id: Id }, success: Schema.Array(DocumentVersion), error: NotFound }),
  Rpc.make("document.archive", {
    payload: { commandId, project: ProjectRef, slug: Schema.String },
    success: write(DocumentSummary),
    error: Schema.Union([NotFound, Invalid]),
  }),

  // Backups of the data folder (database and assets). `backup.create` takes a manual one now and
  // prunes old ones; `backup.list` is newest first. Restoring happens offline, in the CLI.
  Rpc.make("backup.create", { payload: {}, success: Backup }),
  Rpc.make("backup.list", { payload: {}, success: Schema.Array(Backup) }),

  // The server's build (CEL-37): version, commit, start time and the web app it serves. A tab asks on
  // every (re)connect and offers a reload when the web build differs from the one it loaded.
  Rpc.make("server.build", { payload: {}, success: ServerBuild }),
  // Every build the server has run (CEL-50), newest first, a page at a time: `before` is the previous
  // page's `next` (a build number); `limit` defaults to 50, at most 200.
  Rpc.make("builds.list", {
    payload: { before: Schema.optionalKey(Schema.Number), limit: Schema.optionalKey(Schema.Number) },
    success: BuildPage,
    error: Invalid,
  }),

  // Search (CEL-11, CEL-43): tasks (key, title, description), comments, review packets and documents
  // through one SQLite FTS5 index kept current in the same transaction as each change, plus project and
  // label names. `workspaceId` searches a workspace (the ⌘K bar); otherwise `project` searches one
  // project (`cello search`). A task key ("CEL-15") jumps to it and finds what mentions it; words match
  // the start of words, stemmed ("videos" finds "video"), all of them required. `limit`: hits per kind,
  // 5 by default, at most 50.
  Rpc.make("search.query", {
    payload: {
      query: Schema.String,
      workspaceId: Schema.optionalKey(Id),
      project: Schema.optionalKey(ProjectRef),
      kinds: Schema.optionalKey(Schema.Array(SearchKind)),
      limit: Schema.optionalKey(Schema.Number),
    },
    success: SearchResults,
    error: Schema.Union([NotFound, Invalid]),
  }),

  // What a task is linked to (CEL-215): its parent and subtasks, the pages, questions and review packets
  // on it, a packet's PR links, and every task, comment, packet, question or page that names its key
  // (`CEL-15`), as nodes and edges for `cello related` and the graph view. `key` is a task key; `depth` is
  // 1 (default) or 2 steps out; anything else is Invalid. At most 200 nodes (`truncated` says so).
  Rpc.make("task.related", {
    payload: { key: Schema.String, depth: Schema.optionalKey(Schema.Number) },
    success: TaskGraph,
    error: Schema.Union([NotFound, Invalid]),
  }),

  Rpc.make("comment.list", { payload: { taskId: Id }, success: Schema.Array(Comment), error: NotFound }),
  // Screenshots in comments (CEL-73): Lucas's are uploaded while he writes (POST /tasks/<id>/uploads)
  // and sent by id (`attachmentIds`); an agent's are image files it uploaded first (`files`, POST /uploads),
  // copied into the data folder. The body may be empty when the comment carries a screenshot.
  Rpc.make("comment.add", {
    payload: {
      commandId,
      taskId: Id,
      body: Schema.String,
      attachmentIds: Schema.optionalKey(Schema.Array(Id)),
      files: Schema.optionalKey(Schema.Array(EvidenceFile)),
    },
    success: write(Comment),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("comment.edit", {
    payload: { commandId, id: Id, body: Schema.String },
    success: write(Comment),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("comment.delete", { payload: { commandId, id: Id }, success: write(Comment), error: Schema.Union([NotFound, Invalid]) }),
  // An emoji reaction on a comment (CEL-77): `on` adds the caller's reaction with that emoji, false
  // removes it; either is a no-op (no event) when it's already so. Returns the comment with its reactions.
  Rpc.make("comment.react", {
    payload: { commandId, commentId: Id, emoji: Schema.String, on: Schema.Boolean },
    success: write(Comment),
    error: Schema.Union([NotFound, Invalid]),
  }),
).middleware(CallerMiddleware)

export type CelloRpcs = typeof CelloRpcs
