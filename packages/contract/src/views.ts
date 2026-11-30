// Read models for the CLI (and later MCP): one RPC returns everything a command prints.
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { BuildRecord } from "./build.ts"
import { Actor, Comment, DocumentSummary, Id, Label, Milestone, Project, Status, Task } from "./entities.ts"
import { StreamedEvent } from "./events.ts"

/** A project with the names a command needs to print ids: statuses, labels, milestones and actors (sources). */
const projectFields = {
  project: Project,
  statuses: Schema.Array(Status),
  labels: Schema.Array(Label),
  /** The project's milestones in order, closed ones too (CEL-113); a server from before them sends none. */
  milestones: Schema.Array(Milestone).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  actors: Schema.Array(Actor),
}

/**
 * How far along a milestone is (CEL-113): its tasks that aren't archived, by status category. Canceled
 * ones are left out of `total`; Backlog ones are in it, and counted apart. See @cello/domain/milestone.
 */
export const MilestoneProgress = Schema.Struct({
  total: Schema.Number,
  done: Schema.Number,
  inProgress: Schema.Number,
  todo: Schema.Number,
  backlog: Schema.Number,
  canceled: Schema.Number,
  percent: Schema.Number,
})
export type MilestoneProgress = typeof MilestoneProgress.Type

export const MilestoneSummary = Schema.Struct({ milestone: Milestone, progress: MilestoneProgress })
export type MilestoneSummary = typeof MilestoneSummary.Type

/**
 * An event with the key of the task it's about (null for non-task events). The event decodes leniently,
 * like the event stream (CEL-131) and a task's history (CEL-135): an event type a newer server added reads
 * as `unreadable` instead of failing the whole context reply. Narrow with `isReadable`.
 */
export const Activity = Schema.Struct({ event: StreamedEvent, taskKey: Schema.NullOr(Schema.String) })
export type Activity = typeof Activity.Type

export const ProjectContext = Schema.Struct({
  ...projectFields,
  /** The caller: the human, or the source the CLI was run from. */
  actor: Actor,
  /** The project's latest events, newest first. */
  recent: Schema.Array(Activity),
  /** The project's open milestones in order, with their progress (CEL-113): what's current. */
  openMilestones: Schema.optionalKey(Schema.Array(MilestoneSummary)),
})
export type ProjectContext = typeof ProjectContext.Type

export const TaskList = Schema.Struct({ ...projectFields, tasks: Schema.Array(Task) })
export type TaskList = typeof TaskList.Type

/**
 * A task's events, oldest first: `task.history`, and `task.get`'s history. Read like the event stream
 * (CEL-131): an event this build can't read comes back as unreadable instead of failing the whole
 * response, so an older tab still shows the rest of a task's history (CEL-135).
 */
export const TaskHistory = Schema.Array(StreamedEvent)
export type TaskHistory = typeof TaskHistory.Type

/**
 * What happened on a task beyond its own events (CEL-160): `task.timeline`. The builds that name it in
 * their changes (the release that took it live, and any that shipped a fix later), oldest first. The
 * comment thread weaves these between its comments.
 */
export const TaskTimeline = Schema.Struct({
  releases: Schema.Array(BuildRecord),
})
export type TaskTimeline = typeof TaskTimeline.Type

export const TaskDetail = Schema.Struct({
  ...projectFields,
  task: Task,
  comments: Schema.Array(Comment),
  /** Documents linked to the task that aren't archived, newest first. */
  documents: Schema.Array(DocumentSummary),
  /** Every event about the task, oldest first. */
  history: TaskHistory,
})
export type TaskDetail = typeof TaskDetail.Type

/**
 * A project's labels, archived ones included, for `cello label list`: each with how many of the
 * project's tasks that aren't archived carry it.
 */
export const LabelList = Schema.Struct({
  project: Project,
  labels: Schema.Array(Schema.Struct({ label: Label, tasks: Schema.Number })),
})
export type LabelList = typeof LabelList.Type

/** A project's milestones in order, closed ones too, each with its progress: `cello milestone list` (CEL-113). */
export const MilestoneList = Schema.Struct({ project: Project, milestones: Schema.Array(MilestoneSummary) })
export type MilestoneList = typeof MilestoneList.Type

/** One milestone with its progress and its tasks that aren't archived, in every status: `cello milestone show`. */
export const MilestoneDetail = Schema.Struct({ ...projectFields, milestone: Milestone, progress: MilestoneProgress, tasks: Schema.Array(Task) })
export type MilestoneDetail = typeof MilestoneDetail.Type

/** A project's documents, for `cello doc list`. */
export const DocumentList = Schema.Struct({ project: Project, documents: Schema.Array(DocumentSummary) })
export type DocumentList = typeof DocumentList.Type

/**
 * A page of a project's activity (CEL-45): `activity.list`. Its events newest first, read leniently like
 * the event stream (an event this build can't read is `unreadable`); the workspace's column events
 * that fall between the page's oldest event and `before` are among them.
 */
export const ActivityPage = Schema.Struct({
  events: Schema.Array(StreamedEvent),
  /** Pass as `before` for the next, older page; null when this is the last. */
  next: Schema.NullOr(Schema.Number),
  /** Everyone with activity in the project, for the filter; on the first page (no `before`) only. */
  actorIds: Schema.optionalKey(Schema.Array(Id)),
})
export type ActivityPage = typeof ActivityPage.Type
