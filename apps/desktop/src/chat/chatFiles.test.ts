import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { chatFiles, safeFileName } from "./chatFiles.ts"

const dirs: string[] = []
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-files-"))
  dirs.push(dir)
  return dir
}
afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })))

describe("safeFileName (CEL-245)", () => {
  it("keeps a plain name", () => expect(safeFileName("shot 1.png")).toBe("shot 1.png"))
  it("takes the last part of a path, either slash", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd")
    expect(safeFileName(String.raw`C:\Users\me\a.txt`)).toBe("a.txt")
  })
  it("drops leading dots and control characters, and names an empty one file", () => {
    expect(safeFileName(".env")).toBe("env")
    expect(safeFileName("a\u0000b\nc.png")).toBe("abc.png")
    expect(safeFileName("</attachments>.png")).toBe("attachments.png")
    expect(safeFileName("..")).toBe("file")
    expect(safeFileName("")).toBe("file")
  })
  it("cuts a long name to 120 characters and keeps its extension", () => {
    const name = safeFileName(`${"x".repeat(200)}.webm`)
    expect(name).toHaveLength(120)
    expect(name.endsWith(".webm")).toBe(true)
  })
})

describe("chatFiles (CEL-245)", () => {
  it("saves the original under its id and the image's smaller copy beside it, and says where, from the folder", () => {
    const dir = tempDir()
    const saved = chatFiles(dir, () => "id1").save({ name: "../shot.png", type: "image/png", bytes: new Uint8Array([1, 2, 3]), view: new Uint8Array([7]) })
    expect(saved).toEqual({ id: "id1", name: "shot.png", type: "image/png", size: 3, path: "id1/shot.png", view: "id1-view.jpg" })
    expect([...fs.readFileSync(path.join(dir, "id1", "shot.png"))]).toEqual([1, 2, 3])
    expect([...fs.readFileSync(path.join(dir, "id1-view.jpg"))]).toEqual([7])
  })

  it("a file with no smaller copy has no view", () => {
    const saved = chatFiles(tempDir(), () => "id2").save({ name: "demo.mov", type: "video/quicktime", bytes: new Uint8Array([1]) })
    expect(saved).toEqual({ id: "id2", name: "demo.mov", type: "video/quicktime", size: 1, path: "id2/demo.mov" })
  })
})
