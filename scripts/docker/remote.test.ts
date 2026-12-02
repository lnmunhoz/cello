import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import { filesToSend, parseSshHost, sshArgs } from "./remote.ts"

describe("parseSshHost", () => {
  it("takes ssh:// URLs with an optional user and port", () => {
    expect(parseSshHost("ssh://builder")).toEqual({ target: "builder", port: undefined })
    expect(parseSshHost("ssh://ci@builder.example.com:2222")).toEqual({ target: "ci@builder.example.com", port: "2222" })
    expect(parseSshHost(" ssh://builder/ ")).toEqual({ target: "builder", port: undefined })
  })

  it("refuses anything that isn't an ssh:// host", () => {
    expect(parseSshHost("tcp://builder:2375")).toBeUndefined()
    expect(parseSshHost("builder")).toBeUndefined()
    expect(parseSshHost("ssh://")).toBeUndefined()
    expect(parseSshHost("ssh://a@b@c")).toBeUndefined()
  })
})

describe("sshArgs", () => {
  it("passes the port only when the URL has one", () => {
    expect(sshArgs({ target: "builder", port: undefined }, "true")).toEqual(["builder", "true"])
    expect(sshArgs({ target: "ci@builder", port: "2222" }, "true")).toEqual(["-p", "2222", "ci@builder", "true"])
  })
})

describe("filesToSend", () => {
  it("lists tracked and untracked files but never ignored or deleted ones", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cello-remote-"))
    const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { stdio: "ignore" })
    git("init", "-q")
    fs.writeFileSync(path.join(repo, ".gitignore"), ".env\nnode_modules/\n")
    fs.writeFileSync(path.join(repo, "tracked.ts"), "")
    fs.writeFileSync(path.join(repo, "gone.ts"), "")
    git("add", ".")
    fs.rmSync(path.join(repo, "gone.ts"))
    fs.writeFileSync(path.join(repo, "new.ts"), "")
    fs.writeFileSync(path.join(repo, ".env"), "SECRET=1")
    fs.mkdirSync(path.join(repo, "node_modules"))
    fs.writeFileSync(path.join(repo, "node_modules", "dep.js"), "")

    expect(filesToSend(repo).sort()).toEqual([".gitignore", "new.ts", "tracked.ts"])
    fs.rmSync(repo, { recursive: true, force: true })
  })
})
