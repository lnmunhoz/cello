import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { DB_FILE, DEFAULT_PORT, defaultDataDir, homeOf, isLoopback, LOCK_FILE, LOOPBACK_HOST, LOOPBACK_NAMES, lockPath, parseLock, portOf, readLock, serverUrl } from "./serverLock.ts"

// These values decide where the human's live board is read from (`cello start`, the desktop app, the background
// service). They are pinned here byte for byte; change one only on purpose, with a migration for existing boards.
describe("the defaults a board is found by", () => {
  it("pins the lock file, the database file, the port and the data folder", () => {
    expect(LOCK_FILE).toBe("server.lock")
    expect(DB_FILE).toBe("cello.db")
    expect(DEFAULT_PORT).toBe(4747)
    expect(defaultDataDir("/Users/lucas")).toBe("/Users/lucas/.cello")
  })

  it("puts the lock file inside the data folder, and the server's address on 127.0.0.1", () => {
    expect(lockPath("/Users/lucas/.cello")).toBe("/Users/lucas/.cello/server.lock")
    expect(serverUrl(4747)).toBe("http://127.0.0.1:4747")
  })
})

describe("loopback", () => {
  it("is where the server listens by default, and the names a local page uses", () => {
    expect(LOOPBACK_HOST).toBe("127.0.0.1")
    expect(LOOPBACK_NAMES).toEqual(["127.0.0.1", "localhost"])
  })

  it("isLoopback is 127.0.0.0/8, ::1 and localhost", () => {
    for (const host of ["127.0.0.1", "127.1.2.3", "::1", "[::1]", "localhost", "LOCALHOST"]) expect(isLoopback(host)).toBe(true)
    for (const host of ["0.0.0.0", "::", "192.168.1.2", "100.64.0.1", "cello.box", "127.0.0.1.evil", "1270.0.0.1"]) expect(isLoopback(host)).toBe(false)
  })
})

describe("portOf", () => {
  it("is CELLO_PORT, else 4747 (an empty one counts as not set)", () => {
    expect(portOf({ CELLO_PORT: "4748" })).toBe(4748)
    expect(portOf({})).toBe(4747)
    expect(portOf({ CELLO_PORT: "" })).toBe(4747)
  })
})

describe("homeOf", () => {
  it("is HOME, else the system's home folder (an empty one counts as not set)", () => {
    expect(homeOf({ HOME: "/Users/me" })).toBe("/Users/me")
    expect(homeOf({})).toBe(os.homedir())
    expect(homeOf({ HOME: "" })).toBe(os.homedir())
  })
})

describe("parseLock", () => {
  it("reads a pid and a port", () => {
    expect(parseLock(JSON.stringify({ pid: 4242, port: 4747 }))).toEqual({ pid: 4242, port: 4747 })
  })

  it("reads the machine it was written on, when there is one (CEL-237)", () => {
    expect(parseLock(JSON.stringify({ pid: 4242, port: 4747, host: "box" }))).toEqual({ pid: 4242, port: 4747, host: "box" })
    expect(parseLock(JSON.stringify({ pid: 4242, port: 4747, host: 1 }))).toStrictEqual({ pid: 4242, port: 4747 })
  })

  it("takes a port that isn't there, or isn't a number, as 0 (the server hasn't recorded it yet)", () => {
    expect(parseLock(JSON.stringify({ pid: 4242 }))).toEqual({ pid: 4242, port: 0 })
    expect(parseLock(JSON.stringify({ pid: 4242, port: "4747" }))).toEqual({ pid: 4242, port: 0 })
  })

  it("is no lock without a numeric pid, or when it can't be read", () => {
    expect(parseLock(JSON.stringify({ port: 4747 }))).toBeNull()
    expect(parseLock(JSON.stringify({ pid: "1" }))).toBeNull()
    expect(parseLock("not json")).toBeNull()
    expect(parseLock("")).toBeNull()
  })
})

describe("readLock", () => {
  it("reads the lock file at a path, and is null for a missing or broken one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-lock-"))
    expect(readLock(lockPath(dir))).toBeNull()
    fs.writeFileSync(lockPath(dir), JSON.stringify({ pid: 7, port: 4748 }))
    expect(readLock(lockPath(dir))).toEqual({ pid: 7, port: 4748 })
    fs.writeFileSync(lockPath(dir), "{")
    expect(readLock(lockPath(dir))).toBeNull()
  })

  it("is null when a folder stands where the lock file should be", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-lock-"))
    fs.mkdirSync(lockPath(dir))
    expect(readLock(lockPath(dir))).toBeNull()
  })

  it.skipIf(process.getuid?.() === 0)("is null when the lock file can't be read", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-lock-"))
    fs.writeFileSync(lockPath(dir), JSON.stringify({ pid: 7, port: 4748 }), { mode: 0o000 })
    expect(readLock(lockPath(dir))).toBeNull()
  })
})
