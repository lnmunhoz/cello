import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { fileSettings } from "./fileSettings.ts"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-settings-"))
  dirs.push(dir)
  return dir
}

describe("fileSettings", () => {
  it("reads null for a file that isn't there, and what was written after a write, into a folder it makes", () => {
    const file = path.join(tempDir(), "app", "chat.json")
    const settings = fileSettings(file)
    expect(settings.read()).toBeNull()
    settings.write('{"enabled":false}')
    expect(settings.read()).toBe('{"enabled":false}')
    settings.write('{"enabled":true}')
    expect(settings.read()).toBe('{"enabled":true}')
    expect(fs.readdirSync(path.dirname(file))).toEqual(["chat.json"])
  })

  it("reads \"\" for a file that's there but can't be read, so a caller tells it from a missing one", () => {
    const dir = tempDir()
    fs.mkdirSync(path.join(dir, "board.json"))
    expect(fileSettings(path.join(dir, "board.json")).read()).toBe("")
  })

  it("a write that fails throws and leaves the file as it was, with nothing half-written beside it", () => {
    const dir = tempDir()
    const file = path.join(dir, "chat.json")
    // A folder in the file's place: the staged file can't be renamed over it.
    fs.mkdirSync(file)
    fs.writeFileSync(path.join(file, "inside"), "x")
    expect(() => fileSettings(file).write('{"enabled":false}')).toThrow()
    expect(fs.readdirSync(dir)).toEqual(["chat.json"])
    expect(fs.readdirSync(file)).toEqual(["inside"])
  })
})
