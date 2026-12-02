import * as fs from "node:fs"
import { describe, expect, it } from "vitest"
import { isRecord } from "@cello/domain/record"
import { errorCode, field, hasField, isNumber, isString } from "./field.ts"

describe("field", () => {
  it("reads a key whose value the check accepts", () => {
    expect(field({ a: 1, b: "x" }, "a", isNumber)).toBe(1)
    expect(field({ a: 1, b: "x" }, "b", isString)).toBe("x")
    expect(field({ a: { c: 1 } }, "a", isRecord)).toEqual({ c: 1 })
    expect(field([10, 20], "1", isNumber)).toBe(20)
  })

  it("is undefined when the check refuses the value, or the key is missing or inherited", () => {
    expect(field({ a: 1 }, "a", isString)).toBeUndefined()
    expect(field({ a: [] }, "a", isRecord)).toBeUndefined()
    expect(field({ a: null }, "a", isRecord)).toBeUndefined()
    expect(field({}, "a", isString)).toBeUndefined()
    expect(field({}, "toString", isRecord)).toBeUndefined()
  })

  it("is undefined for a value that is not an object", () => {
    for (const value of [null, undefined, "text", 3, true]) expect(field(value, "length", isNumber)).toBeUndefined()
  })
})

describe("hasField", () => {
  it("is true for a key of the object's own, whatever it holds", () => {
    expect(hasField({ ca: null }, "ca")).toBe(true)
    expect(hasField({ ca: "pem" }, "ca")).toBe(true)
  })

  it("is false for a missing or inherited key and for a value that is not an object", () => {
    expect(hasField({}, "ca")).toBe(false)
    expect(hasField({}, "toString")).toBe(false)
    for (const value of [null, undefined, "text", 3]) expect(hasField(value, "length")).toBe(false)
  })
})

describe("errorCode", () => {
  it("is the code Node puts on an fs error", () => {
    expect(errorCode(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe("ENOENT")
  })

  it("reads the code of a real system error", () => {
    let thrown: unknown
    try {
      fs.readFileSync("/no/such/file/for/cello")
    } catch (error) {
      thrown = error
    }
    expect(errorCode(thrown)).toBe("ENOENT")
  })

  it("is undefined when there is no string code", () => {
    expect(errorCode(new Error("plain"))).toBeUndefined()
    expect(errorCode({ code: 2 })).toBeUndefined()
    expect(errorCode("ENOENT")).toBeUndefined()
    expect(errorCode(null)).toBeUndefined()
  })
})
