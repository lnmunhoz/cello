import type { CelloEvent, EventBody, StreamedEvent } from "@cello/contract/events"
import { describe, expect, it } from "vitest"
import { activityRows, BURST_MS, feedOf, withLive, type ActivityFeed } from "./activity.ts"
import type { BoardState } from "./sync/applyEvents.ts"

const status = (id: string, name: string) => ({ id, workspaceId: "w", name, category: "started", position: "a", color: "#999999", hidden: false, createdAt: 1, updatedAt: 1, deletedAt: null })
const names = {
  actors: {
    me: { id: "me", kind: "human", name: "Lucas", client: null, color: "#000", createdAt: 1 },
    cc: { id: "cc", kind: "agent", name: "Claude Code", client: "Claude Code", color: "#111", createdAt: 1 },
  },
  statuses: { todo: status("todo", "Todo"), doing: status("doing", "In Progress"), review: status("review", "Review"), done: status("done", "Done") },
  labels: {
    bug: { id: "bug", projectId: "p", name: "Bug", color: "#f00", group: "none", createdAt: 1, updatedAt: 1, archivedAt: null },
    ui: { id: "ui", projectId: "p", name: "UI", color: "#0f0", group: "none", createdAt: 1, updatedAt: 1, archivedAt: null },
  },
  milestones: {},
} as unknown as Pick<BoardState, "actors" | "statuses" | "labels" | "milestones">

// Local times, so day boundaries are the test machine's midnight.
const at = (hours: number, minutes: number, seconds = 0) => new Date(2026, 10, 15, hours, minutes, seconds).getTime()

let seq = 0
const ev = (body: EventBody, options: { ts?: number; actor?: string; project?: string | null } = {}): CelloEvent =>
  ({
    seq: ++seq,
    ts: options.ts ?? at(9, 0),
    commandId: `c${seq}`,
    actorId: options.actor ?? "cc",
    source: null,
    workspaceId: "w",
    projectId: options.project === undefined ? "p" : options.project,
    schemaVersion: 1,
    ...body,
  }) as CelloEvent

const move = (id: string, from: string, to: string, options: Parameters<typeof ev>[1] = {}) =>
  ev({ type: "task.moved", id, from: { statusId: from, position: "a" }, to: { statusId: to, position: "b" }, version: 2, task: {} as never }, options)
const comment = (taskId: string, body: string, options: Parameters<typeof ev>[1] = {}) =>
  ev({ type: "comment.added", comment: { id: `cm${seq + 1}`, taskId, body, actorId: "cc", createdAt: 1, updatedAt: 1, deletedAt: null } }, options)
const labels = (id: string, added: ReadonlyArray<string>, removed: ReadonlyArray<string>, options: Parameters<typeof ev>[1] = {}) =>
  ev({ type: "task.labels_changed", id, added, removed, version: 2 }, options)

/** Newest first, as pages hold them. */
const newestFirst = (...events: ReadonlyArray<StreamedEvent>) => [...events].reverse()
const texts = (events: ReadonlyArray<StreamedEvent>) => activityRows(events, names).map((r) => r.text)

describe("activityRows: bursts", () => {
  it("folds one actor's changes to a task within 5 minutes into one row; 5:01 apart is two", () => {
    const first = move("t1", "todo", "doing", { ts: at(9, 0) })
    expect(texts(newestFirst(first, comment("t1", "on it", { ts: at(9, 5) })))).toEqual(["moved it from Todo to In Progress and commented"])
    expect(texts(newestFirst(first, comment("t1", "on it", { ts: at(9, 5, 1) })))).toEqual(["commented", "moved it from Todo to In Progress"])
    expect(BURST_MS).toBe(5 * 60_000)
  })

  it("measures the 5 minutes from the burst's oldest change, so an hour of work isn't one row", () => {
    const steady = [0, 2, 4, 6, 8].map((m) => comment("t1", `step ${m}`, { ts: at(9, m) }))
    expect(activityRows(newestFirst(...steady), names).map((r) => r.text)).toEqual(["commented 3 times", "commented 2 times"])
  })

  it("another actor, another task, or midnight in between starts a new row", () => {
    expect(texts(newestFirst(move("t1", "todo", "doing"), comment("t1", "x", { actor: "me" })))).toHaveLength(2)
    expect(texts(newestFirst(move("t1", "todo", "doing"), comment("t2", "x")))).toHaveLength(2)
    const late = new Date(2026, 10, 15, 23, 58).getTime()
    const early = new Date(2026, 10, 16, 0, 1).getTime()
    expect(texts(newestFirst(move("t1", "todo", "doing", { ts: late }), comment("t1", "x", { ts: early })))).toHaveLength(2)
  })

  it("nets moves out to the first column and the last; there and back says the last move", () => {
    expect(texts(newestFirst(move("t1", "todo", "doing"), move("t1", "doing", "review"), move("t1", "review", "done")))).toEqual(["moved it from Todo to Done"])
    expect(texts(newestFirst(move("t1", "todo", "doing"), move("t1", "doing", "todo")))).toEqual(["moved it from In Progress to Todo"])
  })

  it("lists field edits once, nets labels out, counts comments and quotes the newest one's first line", () => {
    const rows = activityRows(
      newestFirst(
        ev({ type: "task.updated", id: "t1", before: { title: "a" }, after: { title: "b" }, version: 2 }),
        labels("t1", ["bug", "ui"], []),
        ev({ type: "task.updated", id: "t1", before: { title: "b", priority: 1 }, after: { title: "c", priority: 2 }, version: 3 }),
        labels("t1", [], ["bug"]),
        comment("t1", "first"),
        comment("t1", "**Shipped** it\nwith more"),
      ),
      names,
    )
    expect(rows.map((r) => [r.text, r.quote])).toEqual([["changed the title and priority, added UI and commented 2 times", "Shipped it"]])
  })

  it("never folds docs, milestones or columns, even from one actor at once", () => {
    const doc = { id: "d1", workspaceId: "w", projectId: "p", kind: "page", slug: "plan", title: "Plan", summary: "", version: 1, tasks: [], createdByActorId: "cc", updatedByActorId: "cc", updatedBy: { name: "Claude Code", color: "#111" }, createdAt: 1, updatedAt: 1, archivedAt: null } as const
    const rows = activityRows(
      newestFirst(
        ev({ type: "document.published", document: doc }),
        ev({ type: "document.published", document: { ...doc, id: "d2", slug: "spec" } }),
        ev({ type: "milestone.closed", id: "m1" }),
        ev({ type: "milestone.reopened", id: "m1" }),
        ev({ type: "status.created", status: status("qa", "QA") as never }, { project: null }),
        ev({ type: "status.deleted", id: "review", movedTo: "todo" }, { project: null }),
      ),
      names,
    )
    expect(rows.map((r) => r.target)).toEqual([
      { kind: "column", statusId: "review" },
      { kind: "column", statusId: "qa" },
      { kind: "milestone", milestoneId: "m1" },
      { kind: "milestone", milestoneId: "m1" },
      { kind: "document", document: { ...doc, id: "d2", slug: "spec" } },
      { kind: "document", document: doc },
    ])
    expect(rows[0]!.text).toBe("deleted the column Review and moved its tasks to Todo")
  })

  it("names a row by its oldest event, which stays when a newer one joins", () => {
    const a = move("t1", "todo", "doing")
    const b = comment("t1", "x")
    const [row] = activityRows([a], names)
    expect(row).toMatchObject({ id: `row:${a.seq}`, actorId: "cc", ts: a.ts, target: { kind: "task", taskId: "t1" }, live: false })
    expect(activityRows(newestFirst(a, b), names)[0]).toMatchObject({ id: `row:${a.seq}`, events: [b, a] })
  })
})

describe("activityRows: what it reads", () => {
  it("joins a burst split across two pages, and a seq on both only once", () => {
    const a = move("t1", "todo", "doing")
    const b = comment("t1", "x")
    const c = comment("t1", "y")
    const pageOne = [c, b]
    const pageTwo = [b, a] // overlaps after a reload of page one
    expect(activityRows([...pageOne, ...pageTwo], names).map((r) => [r.id, r.text])).toEqual([[`row:${a.seq}`, "moved it from Todo to In Progress and commented 2 times"]])
  })

  it("drops events this build can't read, and events that aren't activity", () => {
    const kept = comment("t1", "x")
    const unreadable = { type: "unreadable", seq: 999, ts: 1, sentType: "task.teleported" } as const
    const reorder = move("t1", "todo", "todo")
    expect(activityRows([unreadable, kept, reorder], names).map((r) => r.events)).toEqual([[kept]])
  })
})

describe("withLive", () => {
  const feed = (events: ReadonlyArray<CelloEvent>): ActivityFeed => feedOf({ events: newestFirst(...events), next: null, actorIds: ["cc"] })

  it("puts new activity of the project on top, marked live, so its row is live", () => {
    const old = move("t1", "todo", "doing")
    const fresh = comment("t1", "x")
    const next = withLive(feed([old]), [fresh], { projectId: "p" })
    expect(next.events).toEqual([fresh, old])
    expect(activityRows(next.events, names, next.live)[0]).toMatchObject({ id: `row:${old.seq}`, live: true })
  })

  it("keeps the same feed when a batch has nothing for it: another project, a reorder, an actor filtered out, or seqs it has", () => {
    const old = comment("t1", "x")
    const start = feed([old])
    expect(withLive(start, [comment("t9", "x", { project: "other" }), move("t1", "todo", "todo"), old], { projectId: "p" })).toBe(start)
    expect(withLive(start, [comment("t1", "y", { actor: "me" })], { projectId: "p", actorIds: ["cc"] })).toBe(start)
  })

  it("takes the workspace's column events, which belong to no project", () => {
    const column = ev({ type: "status.created", status: status("qa", "QA") as never }, { project: null })
    expect(withLive(feed([]), [column], { projectId: "p" }).events).toEqual([column])
  })
})
