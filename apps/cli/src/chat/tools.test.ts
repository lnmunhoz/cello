import { describe, expect, it } from "vitest"
import { cut } from "./tools.ts"

describe("cut: long board text for the model", () => {
  it("cuts by character, never through an emoji's two halves", () => {
    expect(cut("ab", 5)).toBe("ab")
    expect(cut("😀😀😀", 2)).toBe("😀😀…")
    expect(cut("a😀b", 2)).toBe("a😀…")
  })
})
