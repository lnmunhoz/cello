import { describe, expect, it } from "vitest"
import { settleChoices, shownChoice, withSwitch } from "./serverChoice.ts"

const none = { names: [], reads: [] }

describe("the MCP server switches (CEL-241)", () => {
  it("a switch changes the choice it's given: off takes a server's reads with it", () => {
    const on = withSwitch(none, "proxy", "server", true)
    expect(on).toEqual({ names: ["proxy"], reads: [] })
    const reads = withSwitch(on, "proxy", "reads", true)
    expect(reads).toEqual({ names: ["proxy"], reads: ["proxy"] })
    expect(withSwitch(reads, "proxy", "reads", false)).toEqual({ names: ["proxy"], reads: [] })
    expect(withSwitch(reads, "proxy", "server", false)).toEqual(none)
  })

  it("two quick switches build on each other, not on what the app last said", () => {
    const confirmed = none
    const first = withSwitch(shownChoice([], confirmed), "a", "server", true)
    const second = withSwitch(shownChoice([first], confirmed), "b", "server", true)
    expect(second).toEqual({ names: ["a", "b"], reads: [] })
  })

  it("each answer from the app settles the choices sent up to the one it matches", () => {
    const a = { names: ["a"], reads: [] }
    const ab = { names: ["a", "b"], reads: [] }
    expect(settleChoices([a, ab], a)).toEqual([ab])
    // Both answers came in at once.
    expect(settleChoices([a, ab], ab)).toEqual([])
  })

  it("an answer that matches none (the dialog was cancelled) settles the oldest, so the switch goes back", () => {
    const a = { names: ["a"], reads: [] }
    expect(settleChoices([a], none)).toEqual([])
    expect(shownChoice(settleChoices([a], none), none)).toEqual(none)
  })
})
