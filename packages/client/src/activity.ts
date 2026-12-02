// A project's Activity tab (CEL-45), pure: the feed `activityFamily` keeps (page one, then live events on
// top), and the rows it shows. One actor's quick run of changes to a task folds into one row.
import type { DocumentSummary } from "@cello/contract/entities"
import { type CelloEvent, type EventOf, isReadable, type StreamedEvent } from "@cello/contract/events"
import type { ActivityPage } from "@cello/contract/views"
import { ACTIVITY_EVENT_TYPES, isActivity } from "@cello/domain/activity"
import { commentGist } from "@cello/domain/comment"
import { sameDay } from "@cello/domain/day"
import { andList } from "@cello/domain/words"
import { excerpt } from "@cello/text/document"
import { changeOf, type HistoryNames } from "./history.ts"
import type { BoardState } from "./sync/applyEvents.ts"

// Every activity type is a real event type.
ACTIVITY_EVENT_TYPES satisfies ReadonlyArray<CelloEvent["type"]>

/** The most time between a burst's oldest change and its newest. */
export const BURST_MS = 5 * 60_000

/** Page one of a project's activity, with the live events since on top. */
export interface ActivityFeed {
  /** Newest first. */
  readonly events: ReadonlyArray<StreamedEvent>
  /** The seqs that arrived live, after page one loaded. */
  readonly live: ReadonlySet<number>
  /** Page one's `next`: pass as `before` to `activityPageFamily` for the page after it. */
  readonly next: number | null
  /** Everyone with activity in the project, for the filter. */
  readonly actorIds: ReadonlyArray<string>
}

export const feedOf = (page: ActivityPage): ActivityFeed => ({ events: page.events, live: new Set(), next: page.next, actorIds: page.actorIds ?? [] })

/**
 * The feed with a batch's new activity on top, marked live; the same feed when there's none. A batch
 * comes from the board's workspace stream, so an event of no project is the workspace's: a column change.
 */
export const withLive = (
  feed: ActivityFeed,
  batch: ReadonlyArray<CelloEvent>,
  query: { readonly projectId: string; readonly actorIds?: ReadonlyArray<string> | undefined },
): ActivityFeed => {
  const top = feed.events[0]?.seq ?? 0
  const mine = batch.filter((e) => e.seq > top && (e.projectId === query.projectId || e.projectId === null) && isActivity(e))
  // The filter lists everyone with activity here, so a new actor counts whatever the filter shows.
  const actorIds = [...new Set([...feed.actorIds, ...mine.map((e) => e.actorId)])]
  const fresh = mine.filter((e) => query.actorIds === undefined || query.actorIds.includes(e.actorId))
  if (fresh.length === 0 && actorIds.length === feed.actorIds.length) return feed
  return {
    ...feed,
    events: [...[...fresh].reverse(), ...feed.events],
    live: new Set([...feed.live, ...fresh.map((e) => e.seq)]),
    actorIds: actorIds.length === feed.actorIds.length ? feed.actorIds : actorIds,
  }
}

/** The source for the human's own changes. Agents are named by their tool, so no agent's name is this. */
export const YOU = "you"

/** The actors a source stands for: every human for `YOU`, else every agent with that name. */
export const actorIdsOf = (board: Pick<BoardState, "actors">, source: string): ReadonlyArray<string> =>
  Object.values(board.actors)
    .filter((a) => (source === YOU ? a.kind === "human" : a.kind === "agent" && a.name === source))
    .map((a) => a.id)

/** What a row is about, and where a click on it goes. */
export type ActivityTarget =
  | { readonly kind: "task"; readonly taskId: string }
  | { readonly kind: "document"; readonly document: DocumentSummary }
  | { readonly kind: "milestone"; readonly milestoneId: string }
  | { readonly kind: "column"; readonly statusId: string }

export interface ActivityRow {
  /** `row:<oldest seq>`: it stays when a live event joins the row. */
  readonly id: string
  readonly actorId: string
  /** When the newest change was made. */
  readonly ts: number
  readonly target: ActivityTarget
  /** What happened, without who: "moved from Todo to Done and commented 2 times". */
  readonly text: string
  /** The newest comment's first line, when the row has comments. */
  readonly quote: string | null
  /** Newest first. */
  readonly events: ReadonlyArray<CelloEvent>
  /** Its newest change arrived live. */
  readonly live: boolean
}

const targetOf = (e: CelloEvent): ActivityTarget => {
  switch (e.type) {
    case "task.created":
      return { kind: "task", taskId: e.task.id }
    case "comment.added":
      return { kind: "task", taskId: e.comment.taskId }
    case "document.published":
      return { kind: "document", document: e.document }
    case "milestone.created":
      return { kind: "milestone", milestoneId: e.milestone.id }
    case "status.created":
      return { kind: "column", statusId: e.status.id }
    case "status.deleted":
      return { kind: "column", statusId: e.id }
    default: {
      // Every other activity event names the row it changed by `id`.
      const id = "id" in e && typeof e.id === "string" ? e.id : ""
      return e.type.startsWith("milestone.") ? { kind: "milestone", milestoneId: id } : { kind: "task", taskId: id }
    }
  }
}

/**
 * Whether `e` joins the burst `burst` (oldest first): the same actor and task, the same day, within
 * BURST_MS of its oldest. Anchored on the oldest, a newer event can only join the newest row or start
 * one, so a live event never changes the rows below it.
 */
const joins = (burst: ReadonlyArray<CelloEvent>, e: CelloEvent): boolean => {
  const oldest = burst[0]!
  const a = targetOf(oldest)
  const b = targetOf(e)
  return a.kind === "task" && b.kind === "task" && a.taskId === b.taskId && oldest.actorId === e.actorId &&
    sameDay(oldest.ts, e.ts) && e.ts - oldest.ts <= BURST_MS
}

const ofType = <T extends CelloEvent["type"]>(events: ReadonlyArray<CelloEvent>, type: T) => events.filter((e): e is EventOf<T> => e.type === type)

/** A burst's text, from its events oldest first: each kind of change once, netted out. */
const burstText = (events: ReadonlyArray<CelloEvent>, names: HistoryNames): string => {
  // The row names the task after the text: "moved from Todo to Done", not "moved it".
  const change = (e: CelloEvent) => changeOf(e, names, { it: false })
  const parts: string[] = []
  if (events.some((e) => e.type === "task.created")) parts.push("created the task")
  const moves = ofType(events, "task.moved")
  if (moves.length === 1) parts.push(change(moves[0]!))
  else if (moves.length > 1 && moves[0]!.from.statusId !== moves.at(-1)!.to.statusId) {
    const { because: _, ...last } = moves.at(-1)!
    parts.push(change({ ...last, from: moves[0]!.from }))
  }
  const edits = ofType(events, "task.updated")
  if (edits.length > 0) {
    const after: EventOf<"task.updated">["after"] = {}
    for (const e of edits) Object.assign(after, e.after)
    parts.push(change({ ...edits.at(-1)!, after }))
  }
  const labelChanges = ofType(events, "task.labels_changed")
  if (labelChanges.length > 0) {
    const added = new Set<string>()
    const removed = new Set<string>()
    for (const e of labelChanges) {
      for (const id of e.added) {
        if (removed.has(id)) removed.delete(id)
        else added.add(id)
      }
      for (const id of e.removed) {
        if (added.has(id)) added.delete(id)
        else removed.add(id)
      }
    }
    if (added.size + removed.size > 0) parts.push(change({ ...labelChanges.at(-1)!, added: [...added], removed: [...removed] }))
  }
  const milestones = ofType(events, "task.milestone_changed")
  if (milestones.length > 0 && milestones[0]!.before !== milestones.at(-1)!.after) {
    parts.push(change({ ...milestones.at(-1)!, before: milestones[0]!.before }))
  }
  // Archived then restored (or the other way) nets out; one more of the first says it once.
  const archives = events.filter((e) => e.type === "task.archived" || e.type === "task.unarchived")
  if (archives.length > 0 && archives[0]!.type === archives.at(-1)!.type) parts.push(change(archives.at(-1)!))
  const comments = ofType(events, "comment.added").length
  if (comments > 0) parts.push(comments === 1 ? "commented" : `commented ${comments} times`)
  // Everything netted out (moved there and back): say the last change.
  return parts.length > 0 ? andList(parts) : change(events.at(-1)!)
}

/** `burst` is oldest first. */
const rowOf = (burst: ReadonlyArray<CelloEvent>, names: HistoryNames, live: ReadonlySet<number>): ActivityRow => {
  const newest = burst.at(-1)!
  const comment = burst.findLast((e): e is EventOf<"comment.added"> => e.type === "comment.added")
  return {
    id: `row:${burst[0]!.seq}`,
    actorId: newest.actorId,
    ts: newest.ts,
    target: targetOf(newest),
    text: burstText(burst, names),
    quote: comment ? excerpt(commentGist(comment.comment)) : null,
    events: [...burst].reverse(),
    live: live.has(newest.seq),
  }
}

/**
 * The rows for every loaded event (page one with its live events, then older pages, in any order): newest
 * first, each seq once, only activity this build can read. A burst split across two pages joins up.
 */
export const activityRows = (events: ReadonlyArray<StreamedEvent>, names: HistoryNames, live: ReadonlySet<number> = new Set()): ReadonlyArray<ActivityRow> => {
  const bySeq = new Map<number, CelloEvent>()
  for (const e of events) if (isReadable(e) && isActivity(e)) bySeq.set(e.seq, e)
  const sorted = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  const bursts: CelloEvent[][] = []
  for (const e of sorted) {
    const last = bursts.at(-1)
    if (last && joins(last, e)) last.push(e)
    else bursts.push([e])
  }
  return bursts.map((burst) => rowOf(burst, names, live)).reverse()
}
