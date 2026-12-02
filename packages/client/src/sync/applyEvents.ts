// Pure reducer from events to client state. Shared by the web app and any other client.
import type { Actor, DocumentSummary, Label, Milestone, Project, Snapshot, Status, Task, Workspace } from "@cello/contract/entities"
import type { CelloEvent } from "@cello/contract/events"
import { colorFromSeed } from "@cello/domain/color"

type ById<T> = Readonly<Record<string, T>>

export interface BoardState {
  readonly seq: number
  readonly actors: ById<Actor>
  readonly workspaces: ById<Workspace>
  readonly projects: ById<Project>
  readonly statuses: ById<Status>
  readonly labels: ById<Label>
  /** The projects' milestones (CEL-113), closed ones too: a task may still be in one. */
  readonly milestones: ById<Milestone>
  readonly tasks: ById<Task>
  /** Documents without their bodies, archived ones included (the reader loads a body). */
  readonly documents: ById<DocumentSummary>
}

const byId = <T extends { id: string }>(rows: ReadonlyArray<T>): ById<T> =>
  Object.fromEntries(rows.map((row) => [row.id, row]))

export const fromSnapshot = (s: Snapshot): BoardState => ({
  seq: s.seq,
  actors: byId(s.actors),
  workspaces: byId(s.workspaces),
  projects: byId(s.projects),
  statuses: byId(s.statuses),
  labels: byId(s.labels),
  milestones: byId(s.milestones ?? []),
  tasks: byId(s.tasks),
  documents: byId(s.documents),
})

type Collection = Exclude<keyof BoardState, "seq">

/** Copies each collection at most once per batch; untouched rows keep their identity. */
class Draft {
  private copies: { [K in Collection]?: BoardState[K] } = {}
  constructor(private base: BoardState) {}

  get<K extends Collection>(key: K): BoardState[K] {
    return this.copies[key] ?? this.base[key]
  }

  /** The copy of a collection that is safe to change, made on first use. */
  private copyOf<K extends Collection>(key: K): BoardState[K] {
    const copy = this.copies[key] ?? { ...this.base[key] }
    this.copies[key] = copy
    return copy
  }

  set<K extends Collection>(key: K, id: string, row: BoardState[K][string]) {
    Object.assign(this.copyOf(key), { [id]: row })
  }

  delete<K extends Collection>(key: K, id: string) {
    if (!(id in this.get(key))) return
    Reflect.deleteProperty(this.copyOf(key), id)
  }

  update<K extends Collection>(key: K, id: string, change: (row: BoardState[K][string]) => BoardState[K][string]) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- TypeScript can't tie the generic key to its collection's row type
    const row = this.get(key)[id] as BoardState[K][string] | undefined
    if (row !== undefined) this.set(key, id, change(row))
  }

  finish(seq: number): BoardState {
    if (Object.keys(this.copies).length === 0 && seq === this.base.seq) return this.base
    return { ...this.base, ...this.copies, seq }
  }
}

/** Activity on a task that isn't a task event (a comment): its author and time are the last change. */
const activity = (e: CelloEvent, t: Task) => ({
  version: t.version + 1,
  updatedAt: e.ts,
  updatedByActorId: e.actorId,
})

/**
 * A source that first acted after the snapshot (CEL-232): known by the name it sent until a reload brings
 * its actor. Events of older builds carry no source; their actors are in the snapshot.
 */
const learnActor = (d: Draft, e: CelloEvent) => {
  if (e.source === null || e.source === undefined || e.actorId in d.get("actors")) return
  d.set("actors", e.actorId, { id: e.actorId, kind: "agent", name: e.source, client: e.source, color: colorFromSeed(e.source), createdAt: e.ts })
}

const apply = (d: Draft, e: CelloEvent) => {
  switch (e.type) {
    case "workspace.created":
      return d.set("workspaces", e.workspace.id, e.workspace)
    case "workspace.updated":
      return d.update("workspaces", e.id, (w) => ({ ...w, ...e.after, updatedAt: e.ts }))
    case "project.created":
      return d.set("projects", e.project.id, e.project)
    case "project.updated":
      return d.update("projects", e.id, (p) => ({ ...p, ...e.after, updatedAt: e.ts }))
    case "project.archived":
      return d.update("projects", e.id, (p) => ({ ...p, archivedAt: e.ts }))
    case "status.created":
      return d.set("statuses", e.status.id, e.status)
    case "status.updated":
      return d.update("statuses", e.id, (s) => ({ ...s, ...e.after, updatedAt: e.ts }))
    // The row stays (CEL-234): history names the column. Its tasks moved in the same command, each its own event.
    case "status.deleted":
      return d.update("statuses", e.id, (s) => ({ ...s, deletedAt: e.ts, updatedAt: e.ts }))
    case "label.created":
      return d.set("labels", e.label.id, e.label)
    case "label.updated":
      return d.update("labels", e.id, (l) => ({ ...l, ...e.after, updatedAt: e.ts }))
    case "label.archived":
      return d.update("labels", e.id, (l) => ({ ...l, archivedAt: e.ts }))
    case "milestone.created":
      return d.set("milestones", e.milestone.id, e.milestone)
    case "milestone.updated":
      return d.update("milestones", e.id, (m) => ({ ...m, ...e.after, updatedAt: e.ts }))
    case "milestone.closed":
      return d.update("milestones", e.id, (m) => ({ ...m, state: "closed", closedAt: e.ts, updatedAt: e.ts }))
    case "milestone.reopened":
      return d.update("milestones", e.id, (m) => ({ ...m, state: "open", closedAt: null, updatedAt: e.ts }))
    case "task.created":
      return d.set("tasks", e.task.id, e.task)
    case "task.updated":
      return d.update("tasks", e.id, (t) => ({ ...t, ...e.after, version: e.version, updatedAt: e.ts }))
    case "task.moved":
      return d.set("tasks", e.id, e.task)
    case "task.labels_changed":
      return d.update("tasks", e.id, (t) => ({
        ...t,
        labelIds: [...t.labelIds.filter((id) => !e.removed.includes(id)), ...e.added.filter((id) => !t.labelIds.includes(id))],
        version: e.version,
        updatedAt: e.ts,
      }))
    case "task.milestone_changed":
      return d.update("tasks", e.id, (t) => ({ ...t, milestoneId: e.after, version: e.version, updatedAt: e.ts }))
    case "task.archived":
      return d.update("tasks", e.id, (t) => ({ ...t, archivedAt: e.ts, version: e.version, updatedAt: e.ts }))
    case "task.unarchived":
      return d.update("tasks", e.id, (t) => ({ ...t, archivedAt: null, version: e.version, updatedAt: e.ts }))
    // Comments load per task; the board keeps each task's count and latest comment time. A comment is
    // activity: the server set the task's last change and bumped its version in the same command.
    case "comment.added":
      return d.update("tasks", e.comment.taskId, (t) => ({ ...t, ...activity(e, t), commentCount: t.commentCount + 1, lastCommentAt: e.ts }))
    case "comment.edited":
      if (e.taskId === undefined) return // stored before edits named their task
      return d.update("tasks", e.taskId, (t) => ({ ...t, ...activity(e, t), lastCommentAt: e.ts }))
    case "comment.deleted":
      if (e.taskId === undefined) return
      return d.update("tasks", e.taskId, (t) => ({
        ...t,
        ...activity(e, t),
        commentCount: Math.max(0, t.commentCount - 1),
        // The latest remaining comment, from the server; older events didn't say, so it stays.
        lastCommentAt: e.lastCommentAt === undefined ? t.lastCommentAt : e.lastCommentAt,
      }))
    case "document.published":
      return d.set("documents", e.document.id, e.document)
    case "document.updated":
      return d.set("documents", e.id, e.document)
    case "document.archived":
      return d.update("documents", e.id, (doc) => ({ ...doc, archivedAt: e.ts }))
    case "build.recorded":
      return // builds load on the Builds page, not in board state
    case "reaction.added":
    case "reaction.removed":
      return // reactions load with a task's comments (sync/comments.ts); they're no activity on the task
    // Types Cello no longer writes (CEL-231/232/233/235: waking, claims and stages, packets, questions, the inbox,
    // sessions, test runs, the testing profile): old rows still decode, without their payload, and change nothing on the board.
    case "session.orchestrating":
    case "session.wake_scheduled":
    case "session.not_woken":
    case "session.run_started":
    case "session.run_ended":
    case "wake.settings_changed":
    case "task.claimed":
    case "task.claim_taken":
    case "task.released":
    case "task.reopened":
    case "task.claim_ended":
    case "task.stage_changed":
    case "comment.delivered":
    case "session.seen":
    case "agent.seen":
    case "session.waiting":
    case "tests.finished":
    case "review.submitted":
    case "review.decided":
    case "review.withdrawn":
    case "ask.created":
    case "ask.answered":
    case "ask.withdrawn":
    case "profile.changed":
      return
  }
}

/** Apply ordered events; anything at or below the state's seq is ignored. */
export const applyEvents = (state: BoardState, events: ReadonlyArray<CelloEvent>): BoardState => {
  const draft = new Draft(state)
  let seq = state.seq
  for (const e of events) {
    if (e.seq <= seq) continue
    learnActor(draft, e)
    apply(draft, e)
    // Every change to a task records who made it (CEL-5), as the server does in the same command; events
    // that carry the whole task already have it.
    if (e.type.startsWith("task.") && "id" in e && !("task" in e)) {
      draft.update("tasks", e.id, (t) => ({ ...t, updatedByActorId: e.actorId }))
    }
    seq = e.seq
  }
  return draft.finish(seq)
}
