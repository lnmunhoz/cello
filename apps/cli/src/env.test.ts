import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { dataDirOf } from "./env.ts"

// Where `cello start`, the service and every command find the board when nothing says otherwise: ~/.cello
// (the port, 4747, is @cello/host/serverLock's portOf).

describe("dataDirOf", () => {
  it("is CELLO_DATA_DIR before anything else, as a full path", () => {
    expect(dataDirOf({ CELLO_DATA_DIR: "/tmp/board", HOME: "/Users/me" })).toBe("/tmp/board")
    expect(dataDirOf({ CELLO_DATA_DIR: "relative/board", HOME: "/Users/me" })).toBe(path.resolve("relative/board"))
  })

  it("is .cello under HOME without it, and under the system's home folder without HOME", () => {
    expect(dataDirOf({ HOME: "/Users/me" })).toBe("/Users/me/.cello")
    expect(dataDirOf({ CELLO_DATA_DIR: "", HOME: "/Users/me" })).toBe("/Users/me/.cello")
    expect(dataDirOf({})).toBe(path.join(os.homedir(), ".cello"))
    expect(dataDirOf({ HOME: "" })).toBe(path.join(os.homedir(), ".cello"))
  })
})
