import { describe, expect, it } from "vitest"
import { firstFreePort, liveLockPort, realBoardProblem } from "./try.ts"

describe("realBoardProblem: try never opens the human's live board", () => {
  const home = "/Users/me"

  it("refuses ~/.cello", () => {
    expect(realBoardProblem({ dataDir: "/Users/me/.cello", port: 4748, home })).toMatch(/~\/\.cello/)
    expect(realBoardProblem({ dataDir: "/Users/me/.cello/", port: 4748, home })).toMatch(/~\/\.cello/)
  })

  it("refuses port 4747", () => {
    expect(realBoardProblem({ dataDir: "/repo/.cello", port: 4747, home })).toMatch(/4747/)
  })

  it("allows a worktree's own folder on a dev port", () => {
    expect(realBoardProblem({ dataDir: "/repo/.claude/worktrees/x/.cello", port: 4748, home })).toBeNull()
  })
})

describe("firstFreePort: the first port from the start that nothing uses, never 4747", () => {
  it("takes the start when it's free", async () => {
    expect(await firstFreePort(4748, async () => true)).toBe(4748)
  })

  it("skips used ports", async () => {
    const used = new Set([4748, 4749])
    expect(await firstFreePort(4748, async (port) => !used.has(port))).toBe(4750)
  })

  it("skips 4747 even when it's free", async () => {
    expect(await firstFreePort(4747, async () => true)).toBe(4748)
  })

  it("gives up after 50 ports", async () => {
    await expect(firstFreePort(4748, async () => false)).rejects.toThrow(/No free port/)
  })
})

describe("liveLockPort: the port of the server that already holds the folder", () => {
  const alive = () => true
  const dead = () => false

  it("reads a live lock's port", () => {
    expect(liveLockPort('{"pid":12,"port":4750,"host":"x"}', alive)).toBe(4750)
  })

  it("ignores a lock whose process is gone", () => {
    expect(liveLockPort('{"pid":12,"port":4750}', dead)).toBeNull()
  })

  it("ignores no lock, a broken lock and a lock with no port yet", () => {
    expect(liveLockPort(null, alive)).toBeNull()
    expect(liveLockPort("not json", alive)).toBeNull()
    expect(liveLockPort('{"pid":12,"port":0}', alive)).toBeNull()
  })
})
