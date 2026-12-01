// copyAssets while the board runs: the CLI's uploads waiting to be used aren't board data, and a file removed
// between listing and copying (an upload swept, a draft deleted) is left out rather than failing the backup.
import * as fs from "node:fs"
import * as fsp from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { UPLOADS_DIR } from "../upload/Uploads.ts"
import { copyAssets } from "./files.ts"

let dir: string
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

describe("copyAssets", () => {
  it("leaves out the uploads waiting to be used, and a file that disappears mid-copy", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-test-"))
    const from = path.join(dir, "assets")
    const to = path.join(dir, "backup")
    write(path.join(from, UPLOADS_DIR, "01ARZ3NDEKTSV4RRFFQ69G5FAV.png"), "staged")
    write(path.join(from, "task", "uploads", "kept.png"), "a task folder's own file")
    write(path.join(from, "task", "gone.png"), "removed while the backup runs")
    write(path.join(from, "task", "shot.png"), "kept")
    const copy = (source: string, target: string) => {
      if (source.endsWith("gone.png")) fs.rmSync(source)
      return fsp.copyFile(source, target)
    }

    const totals = await copyAssets(from, to, null, copy)

    expect(fs.readdirSync(to)).toEqual(["task"])
    expect(fs.readdirSync(path.join(to, "task")).sort()).toEqual(["shot.png", "uploads"])
    expect(totals).toMatchObject({ files: 2, copied: 2 })
  })
})
