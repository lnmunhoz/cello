import { CliFailure } from "@cello/client/output/errors"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { LocalFiles, McpBoard } from "./McpBoard.ts"
import { TOOLS, upload } from "./tools.ts"

/** A board that records what goes up and names each upload after its file. */
const board = (sent: Array<[string, number]>) =>
  McpBoard.of({
    httpUrl: "http://127.0.0.1:4747",
    flavor: "release",
    project: null,
    source: null,
    explain: String,
    upload: (name, bytes) => Effect.sync(() => (sent.push([name, bytes.length]), `up-${name}`)),
  })

const failure = (effect: Effect.Effect<unknown, CliFailure, McpBoard>) =>
  Effect.map(Effect.flip(Effect.provideService(effect, McpBoard, board([]))), (e) => e.message)

describe("upload", () => {
  it.effect("sends base64 data under its name, with a path that's only that name", () =>
    Effect.gen(function* () {
      const sent: Array<[string, number]> = []
      const files = yield* upload([{ name: "shot.png", data: btoa("abc") }]).pipe(Effect.provideService(McpBoard, board(sent)))
      expect(files).toEqual([{ path: "/mcp/shot.png", upload: "up-shot.png" }])
      expect(sent).toEqual([["shot.png", 3]])
    }))

  it.effect("reads a path through LocalFiles, and refuses one where nothing provides it", () =>
    Effect.gen(function* () {
      const local = LocalFiles.of({ read: (p) => Effect.succeed({ path: `/repo/${p}`, bytes: new Uint8Array(2) }) })
      const files = yield* upload([{ path: "a/b.png" }]).pipe(Effect.provideService(McpBoard, board([])), Effect.provideService(LocalFiles, local))
      expect(files).toEqual([{ path: "/repo/a/b.png", upload: "up-b.png" }])
      expect(yield* failure(upload([{ path: "b.png" }]))).toBe(
        "A file by path works only with `cello mcp` on your machine; send it as data (base64) with its name.",
      )
    }))

  it.effect("refuses a file with neither, a name with a folder, data that isn't base64, and one over the cap", () =>
    Effect.gen(function* () {
      expect(yield* failure(upload([{ name: "a.png" }]))).toBe("Each file needs path, or data (base64) and name.")
      expect(yield* failure(upload([{ name: "../a.png", data: "" }]))).toContain("isn't a file name")
      expect(yield* failure(upload([{ name: "a.png", data: "***" }]))).toBe("a.png's data isn't base64.")
      const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64")
      expect(yield* failure(upload([{ name: "a.mp4", data: big }]))).toMatch(/^a\.mp4 is .* MB; the limit is .* MB\.$/)
    }))
})

describe("TOOLS", () => {
  it("has 20 tools, each with a description and a name MCP accepts", () => {
    expect(TOOLS).toHaveLength(20)
    for (const tool of TOOLS) {
      expect(tool.name).toMatch(/^[a-z_]{1,64}$/)
      expect(tool.description.length).toBeGreaterThan(20)
    }
    expect(TOOLS.filter((t) => t.kind === "destructive").map((t) => t.name)).toEqual(["task_archive", "label_archive", "doc_archive"])
  })
})
