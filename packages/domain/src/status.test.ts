import { describe, expect, it } from "vitest"
import { defaultStatus, deleteRefusal, hideRefusal, isActiveCategory, isClosedCategory, isLiveStatus, kindChangeRefusal, liveStatuses } from "./status.ts"

describe("isClosedCategory", () => {
  it("is true for the finished categories (Done, Canceled) and false for every other", () => {
    expect(isClosedCategory("completed")).toBe(true)
    expect(isClosedCategory("canceled")).toBe(true)
    for (const open of ["backlog", "unstarted", "started"]) expect(isClosedCategory(open)).toBe(false)
  })
})

describe("isActiveCategory", () => {
  it("is true for tasks to do or in progress: what `cello task list` shows by default", () => {
    for (const active of ["unstarted", "started"]) expect(isActiveCategory(active)).toBe(true)
  })

  it("is false for Backlog and the finished categories", () => {
    for (const quiet of ["backlog", "completed", "canceled"]) expect(isActiveCategory(quiet)).toBe(false)
  })

  it("is true for a category this build doesn't know (other, CEL-178): its tasks are work in flight, not to be hidden", () => {
    expect(isActiveCategory("other")).toBe(true)
  })
})

const col = (id: string, category: string, extra: { hidden?: boolean; deletedAt?: number | null; name?: string } = {}) => ({
  id,
  name: extra.name ?? id,
  category,
  hidden: extra.hidden ?? false,
  deletedAt: extra.deletedAt ?? null,
})

// The seeded board: Backlog and Canceled hidden.
const board = [
  col("backlog", "backlog", { hidden: true, name: "Backlog" }),
  col("todo", "unstarted", { name: "Todo" }),
  col("doing", "started", { name: "In Progress" }),
  col("done", "completed", { name: "Done" }),
  col("canceled", "canceled", { hidden: true, name: "Canceled" }),
]

describe("isLiveStatus", () => {
  it("is true until the column is deleted", () => {
    expect(isLiveStatus(col("a", "started"))).toBe(true)
    expect(isLiveStatus(col("a", "started", { deletedAt: 5 }))).toBe(false)
  })

  it("liveStatuses keeps the live ones, in order", () => {
    expect(liveStatuses([col("a", "started"), col("b", "started", { deletedAt: 5 }), col("c", "completed")]).map((s) => s.id)).toEqual(["a", "c"])
  })
})

describe("defaultStatus", () => {
  it("is the first live Backlog column, even a hidden one", () => {
    expect(defaultStatus(board)?.id).toBe("backlog")
  })

  it("skips a deleted Backlog column; then the first visible Not started column", () => {
    const rows = [col("old", "backlog", { deletedAt: 1 }), col("hiddenTodo", "unstarted", { hidden: true }), ...board.slice(1)]
    expect(defaultStatus(rows)?.id).toBe("todo")
  })

  it("then the first visible live column, then any live one", () => {
    expect(defaultStatus([col("x", "completed", { hidden: true }), col("y", "started")])?.id).toBe("y")
    expect(defaultStatus([col("x", "completed", { hidden: true })])?.id).toBe("x")
    expect(defaultStatus([col("x", "completed", { deletedAt: 1 })])).toBeUndefined()
  })
})

describe("deleteRefusal", () => {
  it("allows an empty column without a target, and a full one with a live target", () => {
    expect(deleteRefusal(board, "doing", null, 0)).toBeNull()
    expect(deleteRefusal(board, "doing", "todo", 3)).toBeNull()
  })

  it("refuses tasks without a target: it never guesses", () => {
    expect(deleteRefusal(board, "doing", null, 2)).toMatchObject({ field: "moveTo", reason: expect.stringContaining("2 tasks") })
  })

  it("refuses a target that is the column itself, deleted, or not on this board", () => {
    expect(deleteRefusal(board, "doing", "doing", 1)?.field).toBe("moveTo")
    expect(deleteRefusal([...board, col("gone", "started", { deletedAt: 1 })], "doing", "gone", 1)?.field).toBe("moveTo")
    expect(deleteRefusal(board, "doing", "elsewhere", 1)?.field).toBe("moveTo")
  })

  it("refuses the last live column and the last live Done column", () => {
    expect(deleteRefusal([col("only", "completed"), col("gone", "started", { deletedAt: 1 })], "only", null, 0)).toMatchObject({ field: "id" })
    expect(deleteRefusal(board, "done", "doing", 0)).toMatchObject({ field: "id", reason: expect.stringContaining("Done") })
    expect(deleteRefusal([...board, col("shipped", "completed")], "done", "shipped", 0)).toBeNull()
  })

  it("refuses the last visible live column, in hideRefusal's words; a hidden one may go", () => {
    // Everything but Todo hidden (or deleted): Todo is the only column left on the board.
    const lastVisible = board.map((s) => s.id === "todo" ? s : { ...s, hidden: true, deletedAt: s.id === "doing" ? 1 : null })
    const refusal = { field: "id", reason: "Todo is the last visible column: show another one first" }
    expect(deleteRefusal(lastVisible, "todo", "backlog", 0)).toEqual(refusal)
    expect(hideRefusal(lastVisible, "todo", true)?.reason).toBe(refusal.reason)
    expect(deleteRefusal(lastVisible, "backlog", "todo", 0)).toBeNull()
  })
})

describe("kindChangeRefusal", () => {
  it("refuses moving the last live Done column off Done", () => {
    expect(kindChangeRefusal(board, "done", "started")).toMatchObject({ field: "category" })
    expect(kindChangeRefusal(board, "done", "completed")).toBeNull()
    expect(kindChangeRefusal([...board, col("shipped", "completed")], "done", "started")).toBeNull()
    expect(kindChangeRefusal(board, "todo", "backlog")).toBeNull()
  })
})

describe("hideRefusal", () => {
  it("refuses hiding the last visible live column", () => {
    const one = [col("a", "started"), col("b", "completed", { hidden: true }), col("c", "started", { deletedAt: 1 })]
    expect(hideRefusal(one, "a", true)).toMatchObject({ field: "hidden" })
    expect(hideRefusal(one, "a", false)).toBeNull()
    expect(hideRefusal(board, "todo", true)).toBeNull()
  })
})
