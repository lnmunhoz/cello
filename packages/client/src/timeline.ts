// A task's thread in time order (CEL-160): its comments as cards, and between them one line for each thing
// that happened: a move to another status, the release that took it live. Pure: the web app draws what this
// returns on the task panel.
//
// Lines come from the task's history (status moves) and `task.timeline` (the builds that name it). Left out
// on purpose: label, milestone and title edits, comments and reactions (History keeps them).
import type { BuildRecord } from "@cello/contract/build"
import { isReadable, type StreamedEvent } from "@cello/contract/events"
import type { TaskTimeline } from "@cello/contract/views"

interface LineBase {
  /** Stable across refreshes: the key a list item and its fold state use. */
  readonly id: string
  readonly ts: number
}

export type TimelineLine =
  | (LineBase & {
    readonly kind: "status"
    readonly from: string
    readonly to: string
    readonly actorId: string
    /** The move came from deleting `from` (CEL-234), not anyone's drag. */
    readonly fromDeleted?: true
  })
  | (LineBase & { readonly kind: "release"; readonly build: BuildRecord })

export type TimelineLineKind = TimelineLine["kind"]

/** The names a line needs: statuses by id. */
export interface TimelineNames {
  readonly statuses: Readonly<Record<string, { readonly name: string }>>
}

export interface TimelineInput<C extends { readonly id: string; readonly createdAt: number }> {
  readonly comments: ReadonlyArray<C>
  readonly history: ReadonlyArray<StreamedEvent>
  readonly timeline: TaskTimeline
  readonly statuses: TimelineNames["statuses"]
}

export type TimelineItem<C> =
  | { readonly kind: "comment"; readonly id: string; readonly ts: number; readonly comment: C }
  | { readonly kind: "line"; readonly id: string; readonly ts: number; readonly line: TimelineLine }

/** A run of lines folded into one row: `lines` is all of them in order, `newest` the last, which shows when closed. */
export interface TimelineFold {
  readonly kind: "fold"
  readonly id: string
  readonly lines: ReadonlyArray<TimelineLine>
  readonly newest: TimelineLine
}

export type ThreadItem<C> = TimelineItem<C> | TimelineFold

const historyLine = (e: StreamedEvent, statuses: TimelineNames["statuses"]): TimelineLine | null => {
  if (!isReadable(e) || e.type !== "task.moved" || e.from.statusId === e.to.statusId) return null
  return {
    kind: "status",
    id: `status:${e.seq}`,
    ts: e.ts,
    from: statuses[e.from.statusId]?.name ?? "another status",
    to: statuses[e.to.statusId]?.name ?? "another status",
    actorId: e.actorId,
    ...(e.because === "status.deleted" ? { fromDeleted: true as const } : {}),
  }
}

/** The thread in time order: `comments` and one line for each status move and release. Equal times keep this order: comments, history, releases. */
export const timelineOf = <C extends { readonly id: string; readonly createdAt: number }>(input: TimelineInput<C>): ReadonlyArray<TimelineItem<C>> => {
  const items: Array<TimelineItem<C>> = [
    ...input.comments.map((comment): TimelineItem<C> => ({ kind: "comment", id: comment.id, ts: comment.createdAt, comment })),
    ...input.history.flatMap((e): Array<TimelineItem<C>> => {
      const line = historyLine(e, input.statuses)
      return line ? [{ kind: "line", id: line.id, ts: line.ts, line }] : []
    }),
    ...input.timeline.releases.map((build): TimelineItem<C> => {
      const line: TimelineLine = { kind: "release", id: `release:${build.id}`, ts: build.startedAt, build }
      return { kind: "line", id: line.id, ts: line.ts, line }
    }),
  ]
  // Array.prototype.sort is stable, so equal times keep the order above.
  return items.sort((a, b) => a.ts - b.ts)
}

type LineItem<C> = Extract<TimelineItem<C>, { kind: "line" }>

/** Lines in a row it takes to fold them (Lucas picked three, CEL-160). */
const MIN_TO_FOLD = 3

/**
 * Folds each run of three or more lines before a comment into one row that shows its newest line. The run
 * after the newest comment stays open: it's what just happened. Comments never fold.
 */
export const foldRuns = <C>(items: ReadonlyArray<TimelineItem<C>>): ReadonlyArray<ThreadItem<C>> => {
  const out: Array<ThreadItem<C>> = []
  let run: Array<LineItem<C>> = []
  const flush = (trailing: boolean) => {
    const lines = run.map((r) => r.line)
    if (run.length >= MIN_TO_FOLD && !trailing) out.push({ kind: "fold", id: `fold:${lines[0]!.id}`, lines, newest: lines.at(-1)! })
    else out.push(...run)
    run = []
  }
  for (const item of items) {
    if (item.kind === "line") run.push(item)
    else {
      flush(false)
      out.push(item)
    }
  }
  flush(true)
  return out
}

/** "3 earlier": how many lines the fold hides; its newest line shows. */
export const foldText = (fold: TimelineFold): string => `${fold.lines.length - 1} earlier`

/** One line in plain words: "In Progress → Done", "Released in v0.4.9 · build #12". */
export const timelineLineText = (line: TimelineLine): string => {
  switch (line.kind) {
    case "status":
      return `${line.from} → ${line.to}${line.fromDeleted ? ` · ${line.from} was deleted` : ""}`
    case "release":
      return `Released in v${line.build.version} · build #${line.build.number}`
  }
}
