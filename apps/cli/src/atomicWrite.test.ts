// writeFileAtomically: temp file, fsync, rename, with the old bytes kept in `.bak`.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { writeFileAtomically } from "./atomicWrite.ts"

describe("writeFileAtomically", () => {
  let dir = ""
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-atomic-")))
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const leftovers = (folder: string) => fs.readdirSync(folder).filter((f) => f.includes(".cello-") && f.endsWith(".tmp"))

  it("replaces the file through a temp file in the same folder, keeping the old bytes in .bak and the file's mode", () => {
    const file = path.join(dir, "AGENTS.md")
    fs.writeFileSync(file, "{ \"old\": true }\n", { mode: 0o600 })
    fs.chmodSync(file, 0o600)
    expect(writeFileAtomically(file, "{ \"new\": true }\n")).toEqual({ target: file, backup: `${file}.bak` })
    expect(fs.readFileSync(file, "utf8")).toBe("{ \"new\": true }\n")
    expect(fs.readFileSync(`${file}.bak`, "utf8")).toBe("{ \"old\": true }\n")
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(leftovers(dir)).toEqual([])
  })

  it("a write that fails part way (a full disk) leaves the original as it was and no temp file", () => {
    const file = path.join(dir, "AGENTS.md")
    fs.writeFileSync(file, "{ \"old\": true }\n")
    const full = { writeSync: () => { throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }) } }
    expect(() => writeFileAtomically(file, "{ \"new\": true }\n", { io: full })).toThrow("ENOSPC")
    expect(fs.readFileSync(file, "utf8")).toBe("{ \"old\": true }\n")
    expect(leftovers(dir)).toEqual([])
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
  })

  it("through a symlink (chezmoi, dotfiles), replaces the real file and leaves the link in place", () => {
    const real = path.join(dir, "dotfiles", "AGENTS.md")
    fs.mkdirSync(path.dirname(real))
    fs.writeFileSync(real, "{}\n")
    const link = path.join(dir, "home", ".claude", "AGENTS.md")
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync(real, link)

    expect(writeFileAtomically(link, "{ \"a\": 1 }\n")).toEqual({ target: real, backup: `${real}.bak` })
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(link, "utf8")).toBe("{ \"a\": 1 }\n")
    expect(fs.readFileSync(`${real}.bak`, "utf8")).toBe("{}\n")
    expect(leftovers(path.dirname(real))).toEqual([])
  })

  it("backup: false replaces the file the same way without keeping a .bak", () => {
    const file = path.join(dir, "AGENTS.md")
    fs.writeFileSync(file, "old\n")
    expect(writeFileAtomically(file, "new\n", { backup: false })).toEqual({ target: file, backup: null })
    expect(fs.readFileSync(file, "utf8")).toBe("new\n")
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
    expect(leftovers(dir)).toEqual([])
  })

  it("backup: \"new\" leaves an existing .bak alone and keeps the copy in the first free .bak.N", () => {
    const file = path.join(dir, "AGENTS.md")
    fs.writeFileSync(`${file}.bak`, "oldest\n")
    fs.writeFileSync(file, "one\n")
    expect(writeFileAtomically(file, "two\n", { backup: "new" }).backup).toBe(`${file}.bak.1`)
    expect(writeFileAtomically(file, "three\n", { backup: "new" }).backup).toBe(`${file}.bak.2`)
    expect([fs.readFileSync(`${file}.bak`, "utf8"), fs.readFileSync(`${file}.bak.1`, "utf8"), fs.readFileSync(`${file}.bak.2`, "utf8")])
      .toEqual(["oldest\n", "one\n", "two\n"])
  })

  it("mode: makes the file with that mode, never readable by others even while it's written, and replaces a looser one", () => {
    const file = path.join(dir, "config.json")
    fs.writeFileSync(file, "old", { mode: 0o644 })
    fs.chmodSync(file, 0o644)
    const modes: number[] = []
    const watch = { writeSync: (fd: number, data: string) => (modes.push(fs.fstatSync(fd).mode & 0o777), fs.writeSync(fd, data)) }
    expect(writeFileAtomically(file, "secret", { backup: false, mode: 0o600, io: watch })).toEqual({ target: file, backup: null })
    expect(modes).toEqual([0o600])
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(file, "utf8")).toBe("secret")
    const fresh = path.join(dir, "new", "config.json")
    writeFileAtomically(fresh, "secret", { backup: false, mode: 0o600 })
    expect(fs.statSync(fresh).mode & 0o777).toBe(0o600)
    expect(leftovers(dir)).toEqual([])
  })

  it("creates a new file and its folder, with no .bak", () => {
    const file = path.join(dir, "project", "docs", "AGENTS.md")
    expect(writeFileAtomically(file, "{}\n")).toEqual({ target: file, backup: null })
    expect(fs.readFileSync(file, "utf8")).toBe("{}\n")
  })
})
