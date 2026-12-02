// CEL-239: `path` uploads read only files under the folder `cello mcp` started in, capped on the bytes read.
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { readLocalFile } from "./mcp.ts"

/** A folder `cello mcp` runs in, holding shot.png, next to a secret outside it. */
const setup = () => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-mcp-files-")))
  const cwd = path.join(top, "repo")
  fs.mkdirSync(path.join(cwd, "shots"), { recursive: true })
  fs.writeFileSync(path.join(cwd, "shots", "shot.png"), "png")
  fs.writeFileSync(path.join(top, "secret.json"), "token")
  return { top, cwd, read: readLocalFile(cwd) }
}

const refusal = (effect: Effect.Effect<unknown, { readonly message: string }>) => Effect.map(Effect.flip(effect), (e) => e.message)

const outside = (file: string, cwd: string) =>
  `${file} isn't under ${cwd}, the folder \`cello mcp\` runs in: only files there go up by path. Send another as data (base64) with its name.`

describe("readLocalFile", () => {
  it.effect("reads a file under the folder, by its path from there", () =>
    Effect.gen(function* () {
      const { cwd, read } = setup()
      const file = yield* read("shots/shot.png")
      expect(file.path).toBe(path.join(cwd, "shots", "shot.png"))
      expect(new TextDecoder().decode(file.bytes)).toBe("png")
    }))

  it.effect("refuses an absolute path outside the folder, a path that climbs out with .., and a symlink pointing out", () =>
    Effect.gen(function* () {
      const { top, cwd, read } = setup()
      const secret = path.join(top, "secret.json")
      expect(yield* refusal(read(secret))).toBe(outside(secret, cwd))
      expect(yield* refusal(read("../secret.json"))).toBe(outside("../secret.json", cwd))
      fs.symlinkSync(secret, path.join(cwd, "shots", "link.json"))
      expect(yield* refusal(read("shots/link.json"))).toBe(outside("shots/link.json", cwd))
    }))

  // "There's no file" for a missing file outside would tell an agent whether ../../.ssh/id_ed25519 exists.
  it.effect("refuses a path outside the folder the same way whether a file is there or not", () =>
    Effect.gen(function* () {
      const { top, cwd, read } = setup()
      for (const file of ["../secret.json", "../nope.json", path.join(top, "secret.json"), path.join(top, "nope.json")]) {
        expect(yield* refusal(read(file))).toBe(outside(file, cwd))
      }
    }))

  it.effect("refuses a file over the cap, and says when there's no file", () =>
    Effect.gen(function* () {
      const { cwd, read } = setup()
      // Sparse: the size without writing the bytes.
      fs.writeFileSync(path.join(cwd, "big.mp4"), "")
      fs.truncateSync(path.join(cwd, "big.mp4"), MAX_ATTACHMENT_BYTES + 1)
      expect(yield* refusal(read("big.mp4"))).toMatch(/^big\.mp4 is .* MB; the limit is .* MB\.$/)
      expect(yield* refusal(read("nope.png"))).toBe(`There's no file at ${path.join(cwd, "nope.png")}.`)
      expect(yield* refusal(read("shots"))).toBe(`There's no file at ${path.join(cwd, "shots")}.`)
    }))

  // Some apps start `cello mcp` in / or the home folder, where the CLI's config (the board's token) is "under" it.
  it.effect("refuses every path when the folder is /, the home folder or one above it", () =>
    Effect.gen(function* () {
      for (const cwd of ["/", os.homedir(), path.dirname(os.homedir())]) {
        expect(yield* refusal(readLocalFile(cwd)("notes.md"))).toBe(
          `\`cello mcp\` runs in ${cwd}, which holds your home folder: it sends no file by path from there. Start it in a project folder, or send the file as data (base64) with its name.`,
        )
      }
    }))

  it.effect("refuses a dotfile or anything in a dot-folder, by its path or by a link to it", () =>
    Effect.gen(function* () {
      const { cwd, read } = setup()
      fs.mkdirSync(path.join(cwd, ".git"))
      fs.writeFileSync(path.join(cwd, ".git", "config"), "secret")
      fs.writeFileSync(path.join(cwd, ".env"), "TOKEN=x")
      fs.symlinkSync(path.join(cwd, ".env"), path.join(cwd, "shots", "env.txt"))
      fs.symlinkSync(path.join(cwd, "shots", "shot.png"), path.join(cwd, ".alias"))
      for (const file of [".env", ".git/config", "./.git/config", "shots/../.env", "shots/env.txt", ".alias"]) {
        expect(yield* refusal(read(file))).toBe(
          `${file} is a dotfile or in a dot-folder, which \`cello mcp\` never sends by path. Send it as data (base64) with its name.`,
        )
      }
    }))

  // Opening a FIFO for reading waits for a writer, so `cello mcp` would hang for good on one.
  it.effect.skipIf(process.platform === "win32")("refuses a FIFO without opening it, as it does a folder", () =>
    Effect.gen(function* () {
      const { cwd, read } = setup()
      execFileSync("mkfifo", [path.join(cwd, "pipe")])
      expect(yield* refusal(read("pipe"))).toBe(`There's no file at ${path.join(cwd, "pipe")}.`)
    }))
})
