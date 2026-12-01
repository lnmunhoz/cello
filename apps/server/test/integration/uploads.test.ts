// CEL-237: the CLI uploads each file (POST /uploads?name=<file>) and names it by the id it gets back, since the
// board may run on another machine. What HTTP adds to the service tests (upload/Uploads.test.ts): each status
// code a real server answers, the streamed body stopping at the limit, and the token and origin checks.
import * as fs from "node:fs"
import * as path from "node:path"
import { ACCEPTED } from "@cello/text/attachment"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { UPLOADS_DIR } from "../../src/upload/Uploads.ts"
import { startServer, tempDataDir } from "./harness.ts"

const TOKEN = "0123456789abcdef".repeat(4)
const MB = 1024 * 1024

/** POSTs `body` to /uploads?name=`name`; the status and the JSON answer. */
const post = (port: number, name: string, body: BodyInit, headers: Record<string, string> = {}) =>
  Effect.promise(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/uploads?name=${encodeURIComponent(name)}`, { method: "POST", body, headers })
    const text = await response.text()
    return { status: response.status, body: (text.startsWith("{") ? JSON.parse(text) : text) as { id?: string; reason?: string } | string }
  })

/** `count` chunks of 1 MB as a stream, sent chunked with no Content-Length. */
const megabytes = (count: number) => {
  let sent = 0
  return new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (sent++ < count) controller.enqueue(new Uint8Array(MB))
      else controller.close()
    },
  })
}

const board = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir)
  const staged = path.join(dataDir, "assets", UPLOADS_DIR)
  const waiting = () => (fs.existsSync(staged) ? fs.readdirSync(staged) : [])
  return { port, staged, waiting }
})

describe("POST /uploads", () => {
  it.live("takes the type from the name only, under a new id; refuses a type the board doesn't store", () =>
    Effect.gen(function* () {
      const { port, staged } = yield* board
      const stored = yield* post(port, "../../escape.TXT", "hi")
      expect(stored.status).toBe(201)
      const id = (stored.body as { id: string }).id
      expect(fs.readdirSync(staged)).toEqual([`${id}.txt`])
      expect(yield* post(port, "page.html", "<script>")).toMatchObject({ status: 400, body: { reason: `page.html isn't an image, a video or a text file (accepted: ${ACCEPTED})` } })
    }).pipe(Effect.scoped))

  it.live("stops at 50 MB as the bytes arrive, without a Content-Length, and keeps nothing", () =>
    Effect.gen(function* () {
      const { port, waiting } = yield* board
      expect(yield* post(port, "big.mp4", megabytes(60))).toMatchObject({ status: 413, body: { reason: "big.mp4 is over 50 MB" } })
      expect(waiting()).toEqual([])
    }).pipe(Effect.scoped))

  it.live("sits behind the token and the origin check: the CLI's Bearer header passes, nothing else does", () =>
    Effect.gen(function* () {
      const dataDir = yield* tempDataDir
      const { port } = yield* startServer(dataDir, { token: TOKEN })
      expect((yield* post(port, "a.txt", "x")).status).toBe(401)
      expect((yield* post(port, "a.txt", "x", { authorization: "Bearer wrong" })).status).toBe(401)
      expect((yield* post(port, "a.txt", "x", { authorization: `Bearer ${TOKEN}`, origin: "http://evil.example" })).status).toBe(403)
      expect((yield* post(port, "a.txt", "x", { authorization: `Bearer ${TOKEN}` })).status).toBe(201)
    }).pipe(Effect.scoped))
})
