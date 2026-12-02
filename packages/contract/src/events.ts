// Every change is one of these events. `before`/`after` hold only the fields that changed.
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import * as Struct from "effect/Struct"
import { BuildRecord } from "./build.ts"
import {
  Comment,
  DocumentSummary,
  DueDate,
  Id,
  Label,
  LabelGroup,
  Milestone,
  Millis,
  Priority,
  Project,
  Reaction,
  Status,
  StatusCategory,
  Task,
  Workspace,
} from "./entities.ts"

export const CURRENT_SCHEMA_VERSION = 1

const envelope = {
  seq: Schema.Number,
  ts: Millis,
  commandId: Schema.String,
  actorId: Id,
  /**
   * Where the change came from (CEL-232): the tool that ran the CLI ("Claude Code · T3 Code", "Codex",
   * "CLI"), the name of the actor `actorId` names; null for the human on the board. Absent in older events,
   * whose session, subagent and model columns are no longer read.
   */
  source: Schema.optionalKey(Schema.NullOr(Schema.String)),
  workspaceId: Id,
  projectId: Schema.NullOr(Id),
  schemaVersion: Schema.Literal(CURRENT_SCHEMA_VERSION),
}

const event = <const T extends string, F extends Schema.Struct.Fields>(type: T, fields: F) =>
  Schema.Struct({ ...envelope, type: Schema.Literal(type), ...fields })

const patch = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct(Struct.map(Schema.optionalKey)(fields))

export const WorkspacePatch = patch({ name: Schema.String })
export const ProjectPatch = patch({ name: Schema.String, color: Schema.String, description: Schema.String })
export const StatusPatch = patch({ name: Schema.String, category: StatusCategory, color: Schema.String, hidden: Schema.Boolean, position: Schema.String })
export const LabelPatch = patch({ name: Schema.String, color: Schema.String, group: LabelGroup })
export const MilestonePatch = patch({ name: Schema.String, goal: Schema.String, targetDate: Schema.NullOr(DueDate), position: Schema.String })
export const TaskPatch = patch({
  title: Schema.String,
  description: Schema.String,
  priority: Priority,
  dueDate: Schema.NullOr(DueDate),
  parentId: Schema.NullOr(Id),
})
export const CommentPatch = patch({ body: Schema.String })
const Place = Schema.Struct({ statusId: Id, position: Schema.String })
/**
 * Event types Cello no longer writes: waking and orchestrate mode (CEL-231); claims, stages, review packets
 * and questions for the human (CEL-233); presence, subagents, test runs and comment receipts (CEL-232); the
 * testing profile (CEL-235). Rows of them stay in the events table, so they
 * still decode, with their payload dropped: a task's history shows them as a plain line. Nothing may emit
 * them (EventBody leaves them out).
 */
export const LEGACY_EVENT_TYPES = [
  "session.orchestrating",
  "session.wake_scheduled",
  "session.not_woken",
  "session.run_started",
  "session.run_ended",
  "wake.settings_changed",
  "task.claimed",
  "task.claim_taken",
  "task.released",
  "task.reopened",
  "task.claim_ended",
  "task.stage_changed",
  "comment.delivered",
  "session.seen",
  "agent.seen",
  "session.waiting",
  "tests.finished",
  "review.submitted",
  "review.decided",
  "review.withdrawn",
  "ask.created",
  "ask.answered",
  "ask.withdrawn",
  "profile.changed",
] as const
export type LegacyEventType = (typeof LEGACY_EVENT_TYPES)[number]

export const CelloEvent = Schema.Union([
  event("workspace.created", { workspace: Workspace }),
  event("workspace.updated", { id: Id, before: WorkspacePatch, after: WorkspacePatch }),
  event("project.created", { project: Project }),
  event("project.updated", { id: Id, before: ProjectPatch, after: ProjectPatch }),
  event("project.archived", { id: Id }),
  // Custom columns (CEL-234). A delete's tasks move first, each its own task.moved, in the same command.
  event("status.created", { status: Status }),
  event("status.updated", { id: Id, before: StatusPatch, after: StatusPatch }),
  event("status.deleted", { id: Id, movedTo: Schema.NullOr(Id) }),
  event("label.created", { label: Label }),
  event("label.updated", { id: Id, before: LabelPatch, after: LabelPatch }),
  event("label.archived", { id: Id }),
  // Milestones (CEL-113). `ts` is when one was closed or reopened.
  event("milestone.created", { milestone: Milestone }),
  event("milestone.updated", { id: Id, before: MilestonePatch, after: MilestonePatch }),
  event("milestone.closed", { id: Id }),
  event("milestone.reopened", { id: Id }),
  event("task.created", { task: Task }),
  event("task.updated", { id: Id, before: TaskPatch, after: TaskPatch, version: Schema.Number }),
  // `because` says a move wasn't anyone's drag: its column was deleted (CEL-234).
  event("task.moved", {
    id: Id,
    from: Place,
    to: Place,
    version: Schema.Number,
    task: Task,
    because: Schema.optionalKey(Schema.Literal("status.deleted")),
  }),
  event("task.labels_changed", { id: Id, added: Schema.Array(Id), removed: Schema.Array(Id), version: Schema.Number }),
  // A task's milestone changed (CEL-113): at most one, null for none. `fromLabels` is set only by the
  // migration that turned the Milestone labels into milestones: the labels the task carried, the one it
  // got first and any it also had (it keeps the later one), so its history says what became of them.
  event("task.milestone_changed", {
    id: Id,
    version: Schema.Number,
    before: Schema.NullOr(Id),
    after: Schema.NullOr(Id),
    fromLabels: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  event("task.archived", { id: Id, version: Schema.Number }),
  event("task.unarchived", { id: Id, version: Schema.Number }),
  // A comment is activity on its task: the same command sets the task's last change and version (no
  // task event). Edits and deletes name their task so a board can follow; ones stored before don't. A
  // delete carries the task's new `lastCommentAt` (the latest remaining comment, or null).
  event("comment.added", { comment: Comment }),
  event("comment.edited", { id: Id, taskId: Schema.optionalKey(Id), before: CommentPatch, after: CommentPatch }),
  event("comment.deleted", { id: Id, taskId: Schema.optionalKey(Id), lastCommentAt: Schema.optionalKey(Schema.NullOr(Millis)) }),
  // An emoji reaction on a comment (CEL-77), added or removed (removed carries it as it was). Not
  // activity on the task: its version and last change stay, and a claim doesn't end.
  event("reaction.added", { reaction: Reaction }),
  event("reaction.removed", { reaction: Reaction }),
  // Documents travel without their bodies (every version's body is in `document_versions`); a reader
  // fetches the new body when the version changes.
  event("document.published", { document: DocumentSummary }),
  event("document.updated", { id: Id, version: Schema.Number, document: DocumentSummary }),
  event("document.archived", { id: Id }),
  // A server started on a build it hadn't run before (CEL-50). Builds belong to no workspace, so the
  // same event goes to every workspace, for each one's subscribers. `liveUntil` is null in it.
  event("build.recorded", { build: BuildRecord }),
  Schema.Struct({ ...envelope, type: Schema.Literals(LEGACY_EVENT_TYPES) }),
])
export type CelloEvent = typeof CelloEvent.Type

/**
 * An event this build can't read (CEL-131): a type a newer server added, or a known type in a newer
 * shape. It keeps only the event's seq, the type the server sent and, when it has one, its time (for a
 * task's history line, CEL-135), so a client can skip past it instead of failing its stream. Only ever
 * decoded: a server sends real events, never this.
 */
export const UnreadableEvent = Schema.Struct({ seq: Schema.Number, type: Schema.String, ts: Schema.optionalKey(Schema.Number) }).pipe(
  // "unreadable" is reserved: no real event type may ever use that name.
  Schema.decodeTo(
    Schema.Struct({ type: Schema.Literal("unreadable"), seq: Schema.Number, ts: Schema.optionalKey(Schema.Number), sentType: Schema.String }),
    {
      decode: SchemaGetter.transform(({ seq, type, ts }) => ({ type: "unreadable" as const, seq, ...(ts === undefined ? {} : { ts }), sentType: type })),
      encode: SchemaGetter.transform(({ seq, sentType, ts }) => ({ seq, type: sentType, ...(ts === undefined ? {} : { ts }) })),
    },
  ),
)
export type UnreadableEvent = typeof UnreadableEvent.Type

/**
 * What `events.subscribe` streams: each event as this build reads it, else as unreadable. Members are
 * tried in order, so a known event is always a `CelloEvent`, and the server sends exactly what it sent
 * before; an older client (built before this) reads the wire the same way it always did.
 */
export const StreamedEvent = Schema.Union([CelloEvent, UnreadableEvent])
export type StreamedEvent = typeof StreamedEvent.Type

/** Whether this build could read a streamed event. */
export const isReadable = (event: StreamedEvent): event is CelloEvent => event.type !== "unreadable"

export type CelloEventType = CelloEvent["type"]
export type EventOf<T extends CelloEventType> = Extract<CelloEvent, { type: T }>

/** Body of an event before the store assigns its envelope; never a legacy one. */
export type EventBody = Exclude<CelloEvent, { type: LegacyEventType }> extends infer E
  ? E extends CelloEvent ? Omit<E, keyof typeof envelope> : never
  : never

const decodeCurrent = Schema.decodeUnknownSync(CelloEvent)

export class UnknownSchemaVersion extends Error {
  constructor(readonly version: unknown, readonly type: unknown) {
    super(`Stored event ${String(type)} has schema version ${String(version)}, which this build can't read.`)
  }
}

/**
 * Decode a stored or received event. Older schema versions are upgraded here;
 * an unknown version is a defect and throws.
 */
export const decodeEvent = (raw: unknown): CelloEvent => {
  const version = Predicate.hasProperty(raw, "schemaVersion") ? raw.schemaVersion : undefined
  if (version !== CURRENT_SCHEMA_VERSION) {
    throw new UnknownSchemaVersion(version, Predicate.hasProperty(raw, "type") ? raw.type : undefined)
  }
  return decodeCurrent(raw)
}
