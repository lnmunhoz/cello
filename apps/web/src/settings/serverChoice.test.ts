import { MAX_MCP_SERVERS } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import { asksFirst, shownChoice, switchable } from "./serverChoice.ts"

describe("the MCP server switches (CEL-241)", () => {
  it("switching a server on, or letting its reads run, waits for the app's dialog; switching off doesn't", () => {
    const proxy = { names: ["proxy"], reads: [] }
    expect(asksFirst({ names: [], reads: [] }, { name: "proxy", which: "server", on: true })).toBe(true)
    expect(asksFirst(proxy, { name: "proxy", which: "reads", on: true })).toBe(true)
    expect(asksFirst(proxy, { name: "proxy", which: "server", on: false })).toBe(false)
    expect(asksFirst({ names: ["proxy"], reads: ["proxy"] }, { name: "proxy", which: "reads", on: false })).toBe(false)
    expect(asksFirst(proxy, { name: "proxy", which: "server", on: true })).toBe(false)
  })

  it("a on, then other off while its dialog is up: other can't be flipped, and a cancel puts a back", () => {
    const confirmed = { names: ["other"], reads: [] }
    const waiting = { name: "a", which: "server", on: true } as const
    expect(asksFirst(confirmed, waiting)).toBe(true)
    expect(shownChoice(confirmed, waiting)).toEqual({ names: ["other", "a"], reads: [] })
    expect(switchable(confirmed, "other", waiting)).toBe(false)
    // Cancelled: the app says the servers as they stand, and nothing waits.
    expect(shownChoice(confirmed, null)).toEqual(confirmed)
    expect(switchable(confirmed, "other", null)).toBe(true)
  })

  it("with a on, b on: b and c can't be flipped until b's dialog is answered", () => {
    const confirmed = { names: ["a"], reads: [] }
    const waiting = { name: "b", which: "server", on: true } as const
    for (const name of ["a", "b", "c"]) expect(switchable(confirmed, name, waiting)).toBe(false)
    expect(shownChoice({ names: ["a"], reads: [] }, null).names).toEqual(["a"])
  })

  it("with the most servers on, only those on can be flipped", () => {
    const full = { names: Array.from({ length: MAX_MCP_SERVERS }, (_, i) => `s${i}`), reads: [] }
    expect(switchable(full, "s0", null)).toBe(true)
    expect(switchable(full, "one-more", null)).toBe(false)
  })
})
