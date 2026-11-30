// CEL-160: a task's thread in time order: comments as cards, and between them one line per thing that
// happened (a status move, the release), with runs of lines folded.
import type { BuildRecord } from "@cello/contract/build"
import type { EventBody, StreamedEvent } from "@cello/contract/events"
import type { TaskTimeline } from "@cello/contract/views"
import { describe, expect, it } from "vitest"
import { foldRuns, foldText, timelineLineText, timelineOf, type TimelineItem } from "./timeline.ts"

const statuses = {
  doing: { name: "In Progress" },
  review: { name: "In Review" },
  todo: { name: "Todo" },
}

const ev = (seq: number, ts: number, body: EventBody): StreamedEvent =>
  ({ seq, ts, commandId: "c", actorId: "me", source: null, workspaceId: "w", projectId: "p", schemaVersion: 1, ...body }) as StreamedEvent

const moved = (seq: number, ts: number, from: string, to: string) =>
  ev(seq, ts, { type: "task.moved", id: "t", from: { statusId: from, position: "a" }, to: { statusId: to, position: "b" }, version: seq, task: {} as never })

const build = (over: Partial<BuildRecord> = {}): BuildRecord => ({
  id: "b", number: 53, version: "0.4.9", commit: "abc", webBuiltAt: 1, startedAt: 90_000, lastStartedAt: 90_000, liveUntil: null, changes: [], ...over,
})
const comment = (id: string, createdAt: number) => ({ id, createdAt })

const input = (over: { comments?: ReadonlyArray<{ id: string; createdAt: number }>; history?: ReadonlyArray<StreamedEvent> } & Partial<TaskTimeline> = {}) => ({
  comments: over.comments ?? [],
  history: over.history ?? [],
  timeline: { releases: over.releases ?? [] },
  statuses,
})

const shape = (items: ReadonlyArray<TimelineItem<{ id: string }>>) =>
  items.map((i) => (i.kind === "comment" ? `comment ${i.comment.id}` : `${i.line.kind} @${i.line.ts}`))

/** The words of each line, in order. */
const words = (items: ReadonlyArray<TimelineItem<{ id: string }>>) => items.flatMap((i) => (i.kind === "line" ? [timelineLineText(i.line)] : []))

describe("timelineOf", () => {
  it("puts comments, status moves and releases in time order", () => {
    const items = timelineOf(input({
      comments: [comment("c1", 100), comment("c2", 5_000)],
      history: [moved(1, 200, "todo", "doing"), moved(3, 80_000, "doing", "review")],
      releases: [build({ startedAt: 90_000 })],
    }))
    expect(shape(items)).toEqual(["comment c1", "status @200", "comment c2", "status @80000", "release @90000"])
  })

  it("only a move to another status is a line; a reorder, labels, titles, comments and old claims or stages are not", () => {
    const items = timelineOf(input({
      history: [
        moved(1, 1, "todo", "doing"),
        moved(5, 5, "todo", "todo"),
        ev(6, 6, { type: "task.labels_changed", id: "t", added: ["x"], removed: [], version: 2 } as EventBody),
        ev(7, 7, { type: "task.updated", id: "t", before: {}, after: { title: "b" }, version: 2 } as EventBody),
        ev(8, 8, { type: "task.milestone_changed", id: "t", version: 2, before: null, after: "m" } as EventBody),
        ev(9, 9, { type: "comment.added", comment: {} as never } as EventBody),
        ev(10, 10, { type: "reaction.added", reaction: {} as never } as EventBody),
        ev(11, 11, { type: "task.claimed" } as unknown as EventBody),
        ev(12, 12, { type: "task.stage_changed" } as unknown as EventBody),
        { type: "unreadable", seq: 13, ts: 13, sentType: "task.future" } as StreamedEvent,
      ],
    }))
    expect(shape(items)).toEqual(["status @1"])
  })

  it("a move names both statuses; a release says its version and build", () => {
    expect(words(timelineOf(input({ history: [moved(1, 10, "doing", "review")] })))).toEqual(["In Progress → In Review"])
    expect(words(timelineOf(input({ releases: [build()] })))).toEqual(["Released in v0.4.9 · build #53"])
  })

  it("a move made by deleting its column (CEL-234) says so", () => {
    const deleted = ev(1, 10, { type: "task.moved", id: "t", from: { statusId: "review", position: "a" }, to: { statusId: "doing", position: "b" }, version: 2, task: {} as never, because: "status.deleted" })
    expect(words(timelineOf(input({ history: [deleted] })))).toEqual(["In Review → In Progress · In Review was deleted"])
  })
})

const stages = (n: number, from = 10) =>
  Array.from({ length: n }, (_, i) => moved(100 + from + i, from + i, i % 2 ? "doing" : "todo", i % 2 ? "todo" : "doing"))

const folded = (items: ReadonlyArray<TimelineItem<{ id: string }>>) =>
  foldRuns(items).map((i) => (i.kind === "comment" ? `comment ${i.comment.id}` : i.kind === "fold" ? `fold ${i.lines.length} newest @${i.newest.ts}` : `line @${i.line.ts}`))

// Lucas picked this fold (Nov 18): three or more lines in a row fold, the newest stays visible, and the run
// after the newest comment stays open.
describe("foldRuns", () => {
  const thread = (...runs: number[]) =>
    timelineOf(input({
      comments: runs.map((_, i) => comment(`c${i + 1}`, 1 + i * 100)),
      history: runs.flatMap((n, i) => stages(n, 10 + i * 100)),
    }))

  it("folds a run of three or more into one row that keeps its newest line; one or two lines stay", () => {
    expect(folded(thread(3, 2, 4))).toEqual(["comment c1", "fold 3 newest @12", "comment c2", "line @110", "line @111", "comment c3", "line @210", "line @211", "line @212", "line @213"])
    expect(folded(thread(1, 2))).toEqual(["comment c1", "line @10", "comment c2", "line @110", "line @111"])
  })

  it("the run after the newest comment stays open however long; with no comment at all the one run is the newest", () => {
    expect(folded(timelineOf(input({ history: stages(4) })))).toEqual(["line @10", "line @11", "line @12", "line @13"])
    expect(folded(thread(5))).toEqual(["comment c1", "line @10", "line @11", "line @12", "line @13", "line @14"])
  })

  it("lines before the first comment fold like any run", () => {
    const items = timelineOf(input({ comments: [comment("c1", 500)], history: stages(3, 10) }))
    expect(folded(items)).toEqual(["fold 3 newest @12", "comment c1"])
  })

  it("a newest comment with nothing after it leaves every earlier run folded", () => {
    const done = timelineOf(input({ comments: [comment("c1", 1), comment("c2", 500)], history: stages(3, 10) }))
    expect(folded(done)).toEqual(["comment c1", "fold 3 newest @12", "comment c2"])
  })

  it("a fold carries all its lines in order, and says how many came before the newest", () => {
    const fold = foldRuns(timelineOf(input({ comments: [comment("c1", 1), comment("c2", 500)], history: stages(4, 10) }))).find((i) => i.kind === "fold")
    expect(fold && fold.kind === "fold" && fold.lines.map((l) => l.ts)).toEqual([10, 11, 12, 13])
    expect(fold && fold.kind === "fold" && fold.newest.ts).toBe(13)
    expect(fold && fold.kind === "fold" && foldText(fold)).toBe("3 earlier")
  })
})
