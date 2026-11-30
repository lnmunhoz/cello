// Entities as they travel on the wire and live in client state. Schemas only.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"

/**
 * One of `literals`, or `other` for a value this build doesn't know (CEL-143): a newer server may add a
 * value, and an older board shouldn't lose a whole snapshot over it. The board shows `other` generically.
 * What a server sends is unchanged: a known value encodes as itself.
 */
export const orOther = <const L extends string>(literals: ReadonlyArray<L>) =>
  Schema.String.pipe(
    Schema.decodeTo(
      Schema.Literals([...literals, "other" as const]),
      SchemaTransformation.transform({
        decode: (value: string): L | "other" => ((literals as ReadonlyArray<string>).includes(value) ? (value as L) : "other"),
        encode: (value: L | "other"): string => value,
      }),
    ),
  )

export const Id = Schema.String
export const Millis = Schema.Number
export const DueDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))

/**
 * `waiting`: the category of a Needs input column made before CEL-233; it's a plain column now (CEL-234
 * reworks categories). `other` is only ever read, never stored (CEL-178): a status whose category a newer server added reads as
 * `other` here, so an older board or CLI keeps its snapshot; the board draws it as a plain ring and counts
 * its tasks as in progress. The database's CHECK forbids it, and what the server writes is
 * `KnownStatusCategory`.
 */
export const StatusCategory = orOther(["backlog", "unstarted", "started", "waiting", "completed", "canceled"])
export type StatusCategory = typeof StatusCategory.Type
/** A category the server can store: every one but `other`. */
export type KnownStatusCategory = Exclude<StatusCategory, "other">

/** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export const Priority = Schema.Literals([0, 1, 2, 3, 4])
export type Priority = typeof Priority.Type

export const Actor = Schema.Struct({
  id: Id,
  kind: Schema.Literals(["human", "agent"]),
  name: Schema.String,
  client: Schema.NullOr(Schema.String),
  color: Schema.String,
  createdAt: Millis,
})
export type Actor = typeof Actor.Type

export const Workspace = Schema.Struct({
  id: Id,
  name: Schema.String,
  slug: Schema.String,
  position: Schema.String,
  createdAt: Millis,
  updatedAt: Millis,
  archivedAt: Schema.NullOr(Millis),
})
export type Workspace = typeof Workspace.Type

export const Project = Schema.Struct({
  id: Id,
  workspaceId: Id,
  name: Schema.String,
  key: Schema.String,
  color: Schema.String,
  description: Schema.String,
  repoPath: Schema.NullOr(Schema.String),
  createdAt: Millis,
  updatedAt: Millis,
  archivedAt: Schema.NullOr(Millis),
})
export type Project = typeof Project.Type

export const Status = Schema.Struct({
  id: Id,
  workspaceId: Id,
  name: Schema.String,
  category: StatusCategory,
  position: Schema.String,
  color: Schema.String,
  hidden: Schema.Boolean,
  createdAt: Millis,
  updatedAt: Millis,
})
export type Status = typeof Status.Type

/**
 * What a label says about a task (CEL-52): the kind of work (feature, bug), the part of the product it
 * touches (an area), its milestone, or none of these. The Issues tab's filter groups labels by it, and
 * matches any label within a group and every group picked.
 */
export const LABEL_GROUPS = ["kind", "area", "milestone", "none"] as const
export const LabelGroup = Schema.Literals(LABEL_GROUPS)
export type LabelGroup = typeof LabelGroup.Type

/** What every screen calls each group: the filter panel's headings, `cello label list`, Settings. */
export const LABEL_GROUP_NAMES: Record<LabelGroup, string> = { kind: "Kind", area: "Area", milestone: "Milestone", none: "Other" }

/**
 * A label belongs to one project (CEL-80): each project has its own kinds, areas and milestones, and a
 * name is unique within the project. Projects that use the same name ("bug") each have their own label.
 */
export const Label = Schema.Struct({
  id: Id,
  workspaceId: Id,
  /** Labels inside events stored before labels belonged to a project (CEL-80) read as "" (none). */
  projectId: Id.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  name: Schema.String,
  color: Schema.String,
  /** Labels inside events stored before groups existed (CEL-52) read as `none`. */
  group: LabelGroup.pipe(Schema.withDecodingDefaultKey(Effect.succeed("none" as const))),
  createdAt: Millis,
  updatedAt: Millis,
  archivedAt: Schema.NullOr(Millis),
})
export type Label = typeof Label.Type

/** Open while its work goes on; closed by the human when it's done (CEL-113), which only he does. */
export const MilestoneState = Schema.Literals(["open", "closed"])
export type MilestoneState = typeof MilestoneState.Type

/**
 * A goal for a project, with an optional target date (CEL-113). Each task belongs to at most one
 * (`Task.milestoneId`); its progress is counted from those tasks (@cello/domain/milestone), never
 * stored. Names are unique within the project, ignoring case; `position` is the order the human set.
 */
export const Milestone = Schema.Struct({
  id: Id,
  projectId: Id,
  name: Schema.String,
  /** One line, markdown; empty when none. */
  goal: Schema.String,
  targetDate: Schema.NullOr(DueDate),
  position: Schema.String,
  state: MilestoneState,
  closedAt: Schema.NullOr(Millis),
  createdAt: Millis,
  updatedAt: Millis,
})
export type Milestone = typeof Milestone.Type

export const Task = Schema.Struct({
  id: Id,
  projectId: Id,
  number: Schema.Number,
  key: Schema.String,
  title: Schema.String,
  description: Schema.String,
  statusId: Id,
  priority: Priority,
  position: Schema.String,
  dueDate: Schema.NullOr(DueDate),
  parentId: Schema.NullOr(Id),
  labelIds: Schema.Array(Id),
  /** Its milestone (CEL-113), at most one. The server always sends it; tasks inside events stored before milestones leave it out, which means none. */
  milestoneId: Schema.optionalKey(Schema.NullOr(Id)),
  createdByActorId: Id,
  /**
   * Who changed it last (CEL-5): every task change sets it. Tasks inside events stored before it
   * existed read as null (`withDecodingDefaultKey`); the UI then names the creator.
   */
  updatedByActorId: Schema.NullOr(Id).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /**
   * Its comments that aren't deleted, and when the latest of them was written or edited. Not columns:
   * read with the task. Adding, editing or deleting a comment is activity on the task, so it also sets
   * `updatedAt` and `updatedByActorId`. When `lastCommentAt` is at or after `updatedAt`, the latest activity
   * was a comment written or edited; a delete is a change, not a comment (it leaves `lastCommentAt`
   * at the latest remaining comment, before `updatedAt`).
   */
  commentCount: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  lastCommentAt: Schema.NullOr(Millis).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  version: Schema.Number,
  createdAt: Millis,
  updatedAt: Millis,
  archivedAt: Schema.NullOr(Millis),
})
export type Task = typeof Task.Type

/**
 * An emoji reaction on a comment (CEL-77): one per reacting party (the human, or a source such as Claude
 * Code) and emoji. Removing it deletes the row; the events keep the history.
 */
export const Reaction = Schema.Struct({
  id: Id,
  commentId: Id,
  taskId: Id,
  emoji: Schema.String,
  actorId: Id,
  createdAt: Millis,
})
export type Reaction = typeof Reaction.Type

export const AttachmentKind = Schema.Literals(["image", "video", "file", "link"])
export type AttachmentKind = typeof AttachmentKind.Type

/**
 * Evidence on a task: a file the server copied into `<dataDir>/assets/` (served at
 * `/attachments/<id>`), or a link. Files are never edited; a deleted one keeps its row.
 */
export const Attachment = Schema.Struct({
  id: Id,
  taskId: Id,
  kind: AttachmentKind,
  /** The original file name; for a link, its URL. */
  name: Schema.String,
  /** Links only. */
  url: Schema.NullOr(Schema.String),
  caption: Schema.String,
  /** Files only. */
  mime: Schema.NullOr(Schema.String),
  bytes: Schema.NullOr(Schema.Number),
  /** A video with a poster frame, served at `/attachments/<id>/poster`. */
  hasPoster: Schema.Boolean,
  actorId: Id,
  createdAt: Millis,
  deletedAt: Schema.NullOr(Millis),
})
export type Attachment = typeof Attachment.Type

export const Comment = Schema.Struct({
  id: Id,
  taskId: Id,
  body: Schema.String,
  actorId: Id,
  createdAt: Millis,
  updatedAt: Millis,
  deletedAt: Schema.NullOr(Millis),
  /**
   * Its screenshots (CEL-73): images Lucas pasted or dropped into the comment box, or an agent attached
   * with `cello task comment --attach`. The server always sends it; comments in events stored before
   * CEL-73 have no key, which means none.
   */
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  /**
   * Its emoji reactions (CEL-77), oldest first. Read with the comment, so `comment.added` carries an
   * empty list; events stored before reactions existed leave it out. A reaction changing is its own
   * event (`reaction.added`, `reaction.removed`), never a comment event.
   */
  reactions: Schema.optionalKey(Schema.Array(Reaction)),
})
export type Comment = typeof Comment.Type

/** How an old review packet closed (CEL-233 removed packets; `cello related` still shows old ones). */
export const ReviewDecision = Schema.Literals(["approved", "sent_back", "superseded", "withdrawn"])
export type ReviewDecision = typeof ReviewDecision.Type

/** Where an old question for the human ended up (CEL-233 removed asks; `cello related` still shows old ones). */
export const AskState = Schema.Literals(["open", "answered", "withdrawn", "superseded"])
export type AskState = typeof AskState.Type

/** Docs, specs and pages share one table and one reader; `kind` says what a document is for. */
export const DocumentKind = Schema.Literals(["doc", "spec", "page"])
export type DocumentKind = typeof DocumentKind.Type

/**
 * Who saved a document's latest version, for display: the actor's name and color. Documents carry it
 * because a page may not know an actor that appeared after its snapshot.
 */
export const DocumentAuthor = Schema.Struct({
  name: Schema.String,
  color: Schema.String,
})
export type DocumentAuthor = typeof DocumentAuthor.Type

/** A task a document links to. Keys never change, so the link carries it for clients that don't have the task. */
export const DocumentTask = Schema.Struct({ id: Id, key: Schema.String })
export type DocumentTask = typeof DocumentTask.Type

const documentFields = {
  id: Id,
  workspaceId: Id,
  projectId: Id,
  kind: DocumentKind,
  /** Unique in its project; the reader's URL is `/<project key>/pages/<slug>` and never changes. */
  slug: Schema.String,
  title: Schema.String,
  /** The frontmatter `summary:`, else the first paragraph as plain text. */
  summary: Schema.String,
  /** Bumped by every save that changes something; each one is kept in `document_versions`. */
  version: Schema.Number,
  tasks: Schema.Array(DocumentTask),
  createdByActorId: Id,
  updatedByActorId: Id,
  updatedBy: DocumentAuthor,
  createdAt: Millis,
  updatedAt: Millis,
  archivedAt: Schema.NullOr(Millis),
}

/** A document without its body: what board state, the Docs tab and events carry. */
export const DocumentSummary = Schema.Struct(documentFields)
export type DocumentSummary = typeof DocumentSummary.Type

/**
 * A file published with a document (an image, a video, a text file), served at `/attachments/<id>`.
 * The reader looks a link's target up here to play a linked video instead of following the link.
 */
export const DocumentFile = Schema.Struct({
  id: Id,
  kind: Schema.Literals(["image", "video", "file"]),
  /** The original file name. */
  name: Schema.String,
  mime: Schema.String,
  /** A video with a poster frame, served at `/attachments/<id>/poster`. */
  hasPoster: Schema.Boolean,
})
export type DocumentFile = typeof DocumentFile.Type

/**
 * A document with its markdown body (links to its files point at `/attachments/<id>`), and the files
 * every version of it has published, oldest first.
 */
export const Document = Schema.Struct({ ...documentFields, body: Schema.String, files: Schema.Array(DocumentFile) })
export type Document = typeof Document.Type

/** One saved version of a document, without its body, for the version history. */
export const DocumentVersion = Schema.Struct({
  documentId: Id,
  version: Schema.Number,
  kind: DocumentKind,
  title: Schema.String,
  summary: Schema.String,
  actorId: Id,
  author: DocumentAuthor,
  createdAt: Millis,
})
export type DocumentVersion = typeof DocumentVersion.Type

/**
 * One field of a project's testing profile (CEL-89): how to install, test, start the app or collect
 * evidence in its repo. `source` says who set it last (`cello init`'s detection, an agent, or the
 * human), `updatedAt` when it was last set or confirmed. Field names are in @cello/domain/testingProfile.
 */
export const ProfileSource = Schema.Literals(["detected", "agent", "human"])
export type ProfileSource = typeof ProfileSource.Type

export const ProfileField = Schema.Struct({
  field: Schema.String,
  value: Schema.String,
  source: ProfileSource,
  updatedAt: Millis,
  actorId: Id,
})
export type ProfileField = typeof ProfileField.Type

/** A project's testing profile: its fields that are set, in display order. Current best knowledge, not fixed. */
export const TestingProfile = Schema.Struct({ projectId: Id, fields: Schema.Array(ProfileField) })
export type TestingProfile = typeof TestingProfile.Type

/** Which project a CLI call is about: by key (`--project CEL`), or by the repository folder it runs in. */
export const ProjectRef = Schema.Struct({
  key: Schema.optionalKey(Schema.String),
  /** The main checkout's folder: the parent of `git rev-parse --git-common-dir`. */
  repoPath: Schema.optionalKey(Schema.String),
})
export type ProjectRef = typeof ProjectRef.Type

/** What a subscription or snapshot covers. */
export const Scope = Schema.Union([
  Schema.Struct({ workspaceId: Id }),
  Schema.Struct({ projectId: Id }),
])
export type Scope = typeof Scope.Type

export const Snapshot = Schema.Struct({
  seq: Schema.Number,
  actors: Schema.Array(Actor),
  workspaces: Schema.Array(Workspace),
  projects: Schema.Array(Project),
  statuses: Schema.Array(Status),
  labels: Schema.Array(Label),
  /** The projects' milestones (CEL-113), closed ones included. The server always sends it; left out means none. */
  milestones: Schema.optionalKey(Schema.Array(Milestone)),
  tasks: Schema.Array(Task),
  /** Documents of the projects in scope, archived ones included, without their bodies. */
  documents: Schema.Array(DocumentSummary),
})
export type Snapshot = typeof Snapshot.Type
