// Pure rules for custom columns on the board (CEL-234): next colour, placements for create and
// move left/right, default delete target, and delete dialog counts.
import type { Status } from "@cello/contract/entities"
import { PALETTE } from "@cello/ui"
import { describe, expect, it } from "vitest"
import {
  defaultDeleteTarget,
  deleteTaskSummary,
  isOptimisticStatus,
  kindName,
  moveColumnPlacement,
  newColumnPlacement,
  nextColumnColor,
} from "./columns.ts"

const status = (id: string, name: string, position: string, over: Partial<Status> = {}): Status => ({
  id,
  workspaceId: "w1",
  name,
  category: "started",
  position,
  color: PALETTE[0],
  hidden: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  ...over,
})

describe("isOptimisticStatus", () => {
  it("recognises optimistic ids only", () => {
    expect(isOptimisticStatus("optimistic:abc")).toBe(true)
    expect(isOptimisticStatus("st-1")).toBe(false)
  })
})

describe("kindName", () => {
  it("names every known kind and falls back for unknown categories", () => {
    expect(kindName("backlog")).toBe("Backlog")
    expect(kindName("unstarted")).toBe("Not started")
    expect(kindName("started")).toBe("Active")
    expect(kindName("completed")).toBe("Done")
    expect(kindName("canceled")).toBe("Canceled")
    expect(kindName("other")).toBe("Other")
  })
})

describe("nextColumnColor", () => {
  it("picks the first PALETTE colour no live column uses yet, ignoring case", () => {
    expect(nextColumnColor([])).toBe(PALETTE[0])
    expect(nextColumnColor([{ color: PALETTE[0].toUpperCase() }, { color: PALETTE[1] }])).toBe(PALETTE[2])
  })

  it("wraps back to the first PALETTE colour when every colour is already in use", () => {
    const allUsed = PALETTE.map((color) => ({ color }))
    expect(nextColumnColor(allUsed)).toBe(PALETTE[0])
  })
})

describe("newColumnPlacement", () => {
  it("places a new column right after the last visible column, before trailing hidden ones", () => {
    const statuses = [
      status("backlog", "Backlog", "a0", { hidden: true, category: "backlog" }),
      status("todo", "Todo", "a1", { category: "unstarted" }),
      status("doing", "In Progress", "a2"),
      status("done", "Done", "a3", { category: "completed" }),
      status("canceled", "Canceled", "a4", { hidden: true, category: "canceled" }),
    ]
    const place = newColumnPlacement(statuses)
    expect(place.before).toBeNull()
    expect(place.after).toBe("canceled")
    expect(place.position > "a3" && place.position < "a4").toBe(true)
  })

  it("names only the column below, so a second + Column sent before the first confirms lands after it, in submit order", () => {
    // The server puts a column with only `after` right above it, past any column created meanwhile;
    // naming `before: done` would put the second one between Done and the first.
    const statuses = [
      status("done", "Done", "a3", { category: "completed" }),
      status("optimistic:1", "Review", "a35"),
      status("canceled", "Canceled", "a4", { hidden: true, category: "canceled" }),
    ]
    const place = newColumnPlacement(statuses)
    expect(place).toMatchObject({ before: null, after: "canceled" })
    expect(place.position > "a35" && place.position < "a4").toBe(true)
  })

  it("appends at the end when the last column is visible, and skips optimistic ids", () => {
    const statuses = [
      status("todo", "Todo", "a1"),
      status("done", "Done", "a2"),
      status("optimistic:1", "Review", "a3"),
    ]
    const place = newColumnPlacement(statuses)
    expect(place.before).toBeNull()
    expect(place.after).toBeNull()
    expect(place.position > "a3").toBe(true)
  })
})

describe("moveColumnPlacement", () => {
  const board = [
    status("backlog", "Backlog", "a0", { hidden: true }),
    status("todo", "Todo", "a1"),
    status("secret", "Secret", "a2", { hidden: true }),
    status("doing", "In Progress", "a3"),
    status("review", "Review", "a4"),
    status("done", "Done", "a5"),
    status("canceled", "Canceled", "a6", { hidden: true }),
  ]

  it("moves a visible column left past the previous visible column, leaving hidden columns in place", () => {
    const move = moveColumnPlacement(board, "doing", "left")
    expect(move).not.toBeNull()
    expect(move!.placement.before).toBe("backlog")
    expect(move!.placement.after).toBe("todo")
    expect(move!.position).toBe(1)
    expect(move!.total).toBe(4)
    expect(move!.announcement).toBe("In Progress moved to position 1 of 4")
  })

  it("moves a visible column right past the next visible column, leaving hidden columns in place", () => {
    const move = moveColumnPlacement(board, "todo", "right")
    expect(move).not.toBeNull()
    expect(move!.placement.before).toBe("doing")
    expect(move!.placement.after).toBe("review")
    expect(move!.position).toBe(2)
    expect(move!.total).toBe(4)
    expect(move!.announcement).toBe("Todo moved to position 2 of 4")
  })

  it("returns null at the ends of the visible columns and for hidden columns", () => {
    expect(moveColumnPlacement(board, "todo", "left")).toBeNull()
    expect(moveColumnPlacement(board, "done", "right")).toBeNull()
    expect(moveColumnPlacement(board, "backlog", "right")).toBeNull()
    expect(moveColumnPlacement(board, "secret", "left")).toBeNull()
  })

  it("moves an unfolded hidden column among the shown ones, so Backlog can go anywhere", () => {
    const right = moveColumnPlacement(board, "backlog", "right", ["backlog"])
    expect(right!.placement.before).toBe("todo")
    expect(right!.placement.after).toBe("secret")
    expect(right!.announcement).toBe("Backlog moved to position 2 of 5")
    expect(moveColumnPlacement(board, "backlog", "left", ["backlog"])).toBeNull()
    // An unfolded column is a neighbour too: Todo moves left past it.
    expect(moveColumnPlacement(board, "todo", "left", ["backlog"])!.placement.after).toBe("backlog")
  })
})

describe("defaultDeleteTarget", () => {
  const board = [
    status("backlog", "Backlog", "a0", { hidden: true }),
    status("todo", "Todo", "a1"),
    status("doing", "In Progress", "a2"),
    status("done", "Done", "a3"),
  ]

  it("defaults to the column to the left in board order, or the one to the right when first", () => {
    expect(defaultDeleteTarget(board, "doing")?.id).toBe("todo")
    expect(defaultDeleteTarget(board, "todo")?.id).toBe("backlog")
    expect(defaultDeleteTarget(board, "backlog")?.id).toBe("todo")
  })

  it("skips Done and Canceled kinds for the default, falling back to the plain neighbour when nothing else is left", () => {
    const closing = [
      status("todo", "Todo", "a0", { category: "unstarted" }),
      status("done", "Done", "a1", { category: "completed" }),
      status("canceled", "Canceled", "a2", { category: "canceled", hidden: true }),
      status("qa", "QA", "a3"),
      status("later", "Later", "a4"),
    ]
    expect(defaultDeleteTarget(closing, "qa")?.id).toBe("todo")
    expect(defaultDeleteTarget(closing, "todo")?.id).toBe("qa")
    expect(defaultDeleteTarget(closing, "later")?.id).toBe("qa")
    const onlyClosed = [status("done", "Done", "a0", { category: "completed" }), status("qa", "QA", "a1"), status("x", "Canceled", "a2", { category: "canceled" })]
    expect(defaultDeleteTarget(onlyClosed, "qa")?.id).toBe("done")
    expect(defaultDeleteTarget([status("qa", "QA", "a0"), status("done", "Done", "a1", { category: "completed" })], "qa")?.id).toBe("done")
  })

  it("ignores optimistic columns and returns undefined when no other live column exists", () => {
    expect(defaultDeleteTarget([status("only", "Only", "a0")], "only")).toBeUndefined()
    expect(defaultDeleteTarget([status("todo", "Todo", "a0"), status("optimistic:1", "New", "a1")], "todo")).toBeUndefined()
  })
})

describe("deleteTaskSummary", () => {
  it("returns null when there are no tasks", () => {
    expect(deleteTaskSummary([])).toBeNull()
  })

  it("summarises one project plainly and multiple projects with per-project counts", () => {
    expect(deleteTaskSummary([{ project: { name: "Acme Shop" }, count: 1 }])).toEqual({
      total: 1,
      summary: "1 task in Acme Shop",
    })
    expect(deleteTaskSummary([{ project: { name: "Acme Shop" }, count: 4 }])).toEqual({
      total: 4,
      summary: "4 tasks in Acme Shop",
    })
    expect(
      deleteTaskSummary([
        { project: { name: "Acme Shop" }, count: 4 },
        { project: { name: "Acme API" }, count: 3 },
      ]),
    ).toEqual({
      total: 7,
      summary: "7 tasks across 2 projects: Acme Shop 4 · Acme API 3",
    })
  })
})
