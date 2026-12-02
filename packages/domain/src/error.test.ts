import { describe, expect, it } from "vitest"
import { messageOf } from "./error.ts"

describe("messageOf", () => {
  it("is an Error's own message", () => {
    expect(messageOf(new Error("boom"))).toBe("boom")
    expect(messageOf(new TypeError("bad"))).toBe("bad")
  })

  it("is anything else that was thrown, as text", () => {
    expect(messageOf("plain")).toBe("plain")
    expect(messageOf(42)).toBe("42")
    expect(messageOf(undefined)).toBe("undefined")
    expect(messageOf({ message: "not an Error" })).toBe("[object Object]")
  })
})
