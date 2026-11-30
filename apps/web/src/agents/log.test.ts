import { describe, expect, it } from "vitest"
import { atBottom, codeParts } from "./log.ts"

describe("codeParts", () => {
  it("splits text on its backticks: what's between a pair is code (CEL-170)", () => {
    expect(codeParts("Turn on `showThinkingSummaries` in ~/.claude/settings.json: now.")).toEqual([
      { text: "Turn on ", code: false },
      { text: "showThinkingSummaries", code: true },
      { text: " in ~/.claude/settings.json: now.", code: false },
    ])
    expect(codeParts("no code here")).toEqual([{ text: "no code here", code: false }])
  })
})

describe("atBottom", () => {
  it("within a few pixels of the end counts as the bottom", () => {
    expect(atBottom({ scrollTop: 600, clientHeight: 400, scrollHeight: 1000 })).toBe(true)
    expect(atBottom({ scrollTop: 590, clientHeight: 400, scrollHeight: 1000 })).toBe(true)
    expect(atBottom({ scrollTop: 400, clientHeight: 400, scrollHeight: 1000 })).toBe(false)
  })
})
