import { describe, expect, it } from "vitest"
import { cut, oneLine } from "./cut.ts"

describe("cut", () => {
  it("cuts by character, never through an emoji's two halves", () => {
    expect(cut("ab", 5)).toBe("ab")
    expect(cut("😀😀😀", 2)).toBe("😀😀…")
    expect(cut("a😀b", 2)).toBe("a😀…")
  })
})

describe("oneLine", () => {
  it("collapses whitespace, trims and cuts", () => {
    expect(oneLine("  a\n\tb   c ", 10)).toBe("a b c")
    expect(oneLine("abc def", 3)).toBe("abc…")
  })
})
