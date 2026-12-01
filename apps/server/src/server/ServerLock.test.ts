import { describe, expect, it } from "vitest"
import { isStale } from "./ServerLock.ts"

const here = { hostname: "box", pid: 7, held: false, isAlive: (pid: number) => pid === 7 || pid === 99 }

describe("isStale (CEL-237)", () => {
  it("takes over a lock on this machine whose pid is dead", () => {
    expect(isStale({ pid: 42, port: 4747, host: "box" }, here)).toBe(true)
  })

  it("takes over a lock naming this process's own pid that this process doesn't hold: a restarted container got the crashed one's pid", () => {
    expect(isStale({ pid: 7, port: 4747, host: "box" }, here)).toBe(true)
    expect(isStale({ pid: 7, port: 4747, host: "box" }, { ...here, held: true })).toBe(false)
  })

  it("keeps a lock on this machine whose pid is another live process", () => {
    expect(isStale({ pid: 99, port: 4747, host: "box" }, here)).toBe(false)
  })

  it("never takes over a lock another host wrote (another container on the same folder), dead pid or not", () => {
    expect(isStale({ pid: 42, port: 4747, host: "other" }, here)).toBe(false)
    expect(isStale({ pid: 7, port: 4747, host: "other" }, here)).toBe(false)
  })

  it("reads a lock with no host (an older Cello's) as this machine's", () => {
    expect(isStale({ pid: 42, port: 4747 }, here)).toBe(true)
    expect(isStale({ pid: 99, port: 4747 }, here)).toBe(false)
  })
})
