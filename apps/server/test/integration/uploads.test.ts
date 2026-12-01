// CEL-237: the CLI uploads each file (POST /uploads?name=<file>) and names it by the id it gets back, since the
// board may run on another machine. A real server streams the body, stops at 50 MB or when the waiting uploads
// pass 500 MB, sweeps day-old ones, and a page or comment copies an upload in by its id and its path.
import * as fs from "node:fs"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { ACCEPTED } from "@cello/text/attachment"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { MAX_STAGED_BYTES, UPLOAD_TTL_MS, UPLOADS_DIR } from "../../src/upload/drafts.ts"
import { writePng, writeSparse, writeText } from "../../src/testing/media.ts"
import { AGENT_SOURCE, connect, startServer, tempDataDir, upload } from "./harness.ts"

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
  const human = yield* connect(port)
  const agent = yield* connect(port, AGENT_SOURCE)
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
  const staged = path.join(dataDir, "assets", UPLOADS_DIR)
  const waiting = () => (fs.existsSync(staged) ? fs.readdirSync(staged) : [])
  return { dataDir, port, human, agent, project, staged, waiting }
})

describe("POST /uploads", () => {
  it.live("a page's uploads: publishing, then republishing the same file, gives one page with one copy of it; the uploads are used up", () =>
    Effect.gen(function* () {
      const { dataDir, port, agent, project, waiting } = yield* board
      const png = writePng(dataDir, "board.png")
      const source = path.join(dataDir, "report.md")
      const publish = (files: ReadonlyArray<{ path: string; upload: string }>) =>
        agent["document.publish"]({ commandId: newCommandId(), project: { key: project.key }, body: "# Report\n\n![The board](board.png)", sourcePath: source, files })

      const first = yield* publish([yield* upload(port, png)])
      const again = yield* publish([yield* upload(port, png)])
      expect(again.seq).toBeNull()
      expect(again.result.id).toBe(first.result.id)
      expect(again.result.files.map((f) => f.id)).toEqual(first.result.files.map((f) => f.id))
      expect(first.result.files).toMatchObject([{ name: "board.png", kind: "image", mime: "image/png" }])
      expect(first.result.body).toBe(`# Report\n\n![The board](/attachments/${first.result.files[0]!.id})`)
      expect(fs.readdirSync(path.join(dataDir, "assets", "documents", first.result.id))).toHaveLength(1)
      expect(waiting()).toEqual([])
      const served = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/attachments/${first.result.files[0]!.id}`).then((r) => r.arrayBuffer()))
      expect(Buffer.from(served).equals(fs.readFileSync(png))).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a comment's evidence: the uploaded image with its caption", () =>
    Effect.gen(function* () {
      const { dataDir, port, agent, project, waiting } = yield* board
      const { result: task } = yield* agent["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Evidence" })
      const shot = yield* upload(port, writePng(dataDir, "empty.png"))
      const { result } = yield* agent["comment.add"]({ commandId: newCommandId(), taskId: task.id, body: "Done", files: [{ ...shot, caption: "The empty state" }] })
      expect(result.attachments).toMatchObject([{ name: "empty.png", kind: "image", caption: "The empty state" }])
      expect(waiting()).toEqual([])
    }).pipe(Effect.scoped))

  it.live("an upload id the server didn't make, or one already used, is refused", () =>
    Effect.gen(function* () {
      const { dataDir, port, agent, project } = yield* board
      const png = writePng(dataDir, "board.png")
      const publish = (upload: string) =>
        Effect.flip(agent["document.publish"]({ commandId: newCommandId(), project: { key: project.key }, body: "# Report", files: [{ path: png, upload }] }))
      expect(yield* publish("01ARZ3NDEKTSV4RRFFQ69G5FAV")).toMatchObject({ _tag: "Invalid", field: "files" })
      expect(yield* publish("../../cello.db")).toMatchObject({ _tag: "Invalid", field: "files" })
      const used = yield* upload(port, png)
      yield* agent["document.publish"]({ commandId: newCommandId(), project: { key: project.key }, body: "# Report", files: [used] })
      expect(yield* publish(used.upload)).toMatchObject({ _tag: "Invalid", field: "files" })
    }).pipe(Effect.scoped))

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

  it.live("refuses with 413 once the waiting uploads would pass 500 MB together", () =>
    Effect.gen(function* () {
      const { port, staged } = yield* board
      fs.mkdirSync(staged, { recursive: true })
      writeSparse(staged, "01ARZ3NDEKTSV4RRFFQ69G5FAV.mp4", MAX_STAGED_BYTES - 2)
      expect((yield* post(port, "fits.txt", "ok")).status).toBe(201)
      expect(yield* post(port, "full.txt", "x")).toMatchObject({ status: 413 })
    }).pipe(Effect.scoped))

  it.live("sweeps uploads a day old when the next one arrives", () =>
    Effect.gen(function* () {
      const { dataDir, port, staged, waiting } = yield* board
      const old = yield* upload(port, writeText(dataDir, "old.log", "x"))
      const aged = (Date.now() - UPLOAD_TTL_MS - 60_000) / 1000
      fs.utimesSync(path.join(staged, `${old.upload}.log`), aged, aged)
      const fresh = yield* upload(port, writeText(dataDir, "fresh.log", "y"))
      expect(waiting()).toEqual([`${fresh.upload}.log`])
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
