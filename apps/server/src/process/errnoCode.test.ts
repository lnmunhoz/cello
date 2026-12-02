import * as fs from "node:fs"
import { describe, expect, it } from "vitest"
import { errnoCode } from "./errnoCode.ts"

describe("errnoCode", () => {
  it("reads the code of a real system error", () => {
    let thrown: unknown
    try {
      fs.readFileSync("/no/such/file/for/cello")
    } catch (error) {
      thrown = error
    }
    expect(errnoCode(thrown)).toBe("ENOENT")
  })

  it("is undefined for anything without a string code", () => {
    expect(errnoCode(new Error("plain"))).toBeUndefined()
    expect(errnoCode({ code: 5 })).toBeUndefined()
    expect(errnoCode(null)).toBeUndefined()
    expect(errnoCode("EEXIST")).toBeUndefined()
  })
})
