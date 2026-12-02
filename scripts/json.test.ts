import { describe, expect, it } from "vitest"
import { parseJsonObject, stringList, stringMap } from "./json.ts"

describe("parseJsonObject", () => {
  it("parses an object and refuses anything else, naming the file", () => {
    expect(parseJsonObject('{"version":"1.0.0","workspaces":["a/*"]}', "package.json")).toEqual({ version: "1.0.0", workspaces: ["a/*"] })
    for (const text of ["[]", "null", "3", '"x"']) expect(() => parseJsonObject(text, "x.json")).toThrow("x.json isn't a JSON object.")
  })
})

describe("stringList and stringMap", () => {
  it("keep the strings and give an empty value for what isn't a list or an object", () => {
    expect(stringList(["a", 1, "b", null])).toEqual(["a", "b"])
    expect(stringList(undefined)).toEqual([])
    expect(stringList({ a: "b" })).toEqual([])
    expect(stringMap({ effect: "4.1.4", odd: 1 })).toEqual({ effect: "4.1.4" })
    expect(stringMap(["a"])).toEqual({})
    expect(stringMap(undefined)).toEqual({})
  })
})
