// Statuses, labels, milestones, workspaces and priorities by the name someone typed (CEL-153).
import { describe, expect, it } from "vitest"
import { findNamed, nameOf, nameProblemText, priorityOf, sameName } from "./names.ts"

describe("sameName", () => {
  it("ignores case and spaces at either end", () => {
    expect(sameName(" In Progress ", "in progress")).toBe(true)
    expect(sameName("ui", "uix")).toBe(false)
  })
})

describe("findNamed", () => {
  const labels = [{ id: "1", name: "board" }, { id: "2", name: "cli" }, { id: "3", name: "ui" }, { id: "4", name: "feature" }]

  it("finds a row in any case, in its own spelling", () => {
    expect(findNamed("label", labels, "Board")).toEqual({ found: labels[0] })
    expect(findNamed("label", labels, " CLI ")).toEqual({ found: labels[1] })
  })

  it("a miss names what was asked for, the names there are and the close ones; the caller words it", () => {
    expect(findNamed("label", labels, "bord")).toEqual({
      problem: { kind: "label", name: "bord", names: ["board", "cli", "ui", "feature"], close: ["board"] },
    })
    expect(findNamed("status", [], "Doing")).toEqual({ problem: { kind: "status", name: "Doing", names: [], close: [] } })
  })
})

describe("priorityOf", () => {
  it("reads names in any case, and the numbers 0 to 4", () => {
    expect(priorityOf("URGENT")).toEqual({ found: 1 })
    expect(priorityOf("none")).toEqual({ found: 0 })
    expect(priorityOf("4")).toEqual({ found: 4 })
  })

  it("anything else is a problem listing the priorities", () => {
    expect(priorityOf("asap")).toEqual({ problem: { kind: "priority", name: "asap", names: ["urgent", "high", "medium", "low", "none"], close: [] } })
    expect(priorityOf("constructor")).toMatchObject({ problem: { kind: "priority" } })
  })
})

describe("nameProblemText", () => {
  const problem = { kind: "label" as const, name: " deck ", names: ["decks", "deco", "server"], close: ["decks", "deco"] }
  it("says what wasn't found, where and what's close, without the list each caller words its own way", () => {
    expect(nameProblemText(problem)).toBe('No label named "deck" (did you mean decks or deco?)')
    expect(nameProblemText({ ...problem, close: ["a", "b", "c"] }, { projectKey: "CEL" })).toBe('No label named "deck" in CEL (did you mean a, b or c?)')
    expect(nameProblemText({ ...problem, kind: "status", close: [] }, { word: "column" })).toBe('No column named "deck"')
    expect(nameProblemText(problem, { lead: "none" })).toBe('none named "deck" (did you mean decks or deco?)')
  })
})

describe("nameOf", () => {
  it("a row's name by id, or the stand-in when there's none", () => {
    const rows = [{ id: "s1", name: "Todo" }]
    expect(nameOf(rows, "s1")).toBe("Todo")
    expect(nameOf(rows, "s9")).toBe("?")
    expect(nameOf(rows, null, null)).toBeNull()
  })
})
