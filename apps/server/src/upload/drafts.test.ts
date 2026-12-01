// The CLI's uploads (CEL-237): stored under a new id with only the name's extension, counted as they arrive so
// an oversized body stops being read, capped all together, found only by an id this store made, and swept a day
// after the upload.
import * as fs from "node:fs"
import * as path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"
import * as AssetStore from "../attachment/AssetStore.ts"
import { writeSparse } from "../testing/media.ts"
import { tempDataDir } from "../testing/tempDir.ts"
import * as Drafts from "./drafts.ts"

const MB = 1024 * 1024

const setup = Effect.gen(function* () {
  const assets = AssetStore.make({ dir: path.join(yield* tempDataDir, "assets") })
  return { assets, uploads: Drafts.makeUploads(assets), dir: assets.resolve(Drafts.UPLOADS_DIR) }
})

/** `count` chunks of `size` bytes, counting how many were read. */
const chunks = (count: number, size: number) => {
  const read = { chunks: 0 }
  const stream = Stream.fromIterable(Array.from({ length: count }, () => new Uint8Array(size))).pipe(Stream.tap(() => Effect.sync(() => read.chunks++)))
  return { stream, read }
}

describe("Uploads", () => {
  it.effect("stores the bytes under a new id with the name's extension, and finds them by that id until released", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      const { id } = yield* uploads.stage("../../Shot.PNG", Stream.make(new Uint8Array([1, 2]), new Uint8Array([3])))
      expect(fs.readdirSync(dir)).toEqual([`${id}.png`])
      expect(yield* uploads.find(id)).toEqual({ id, file: path.join(dir, `${id}.png`), ext: ".png", bytes: 3 })
      yield* uploads.release([id])
      expect(yield* uploads.find(id)).toBeNull()
    }).pipe(Effect.scoped))

  it.effect("refuses a type the board doesn't store, and finds nothing for an id it didn't make", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      expect(yield* Effect.flip(uploads.stage("page.html", Stream.make(new Uint8Array([1]))))).toMatchObject({ _tag: "Invalid", field: "name" })
      expect(yield* Effect.flip(uploads.stage("", Stream.make(new Uint8Array([1]))))).toMatchObject({ _tag: "Invalid" })
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "mine.png"), "x")
      for (const id of ["mine", "../../cello.db", "01ARZ3NDEKTSV4RRFFQ69G5FAV/../x", "01ARZ3NDEKTSV4RRFFQ69G5FAV"]) expect(yield* uploads.find(id)).toBeNull()
    }).pipe(Effect.scoped))

  it.effect("stops reading at 50 MB and keeps nothing; exactly 50 MB is fine", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      const over = chunks(60, MB)
      expect(yield* Effect.flip(uploads.stage("big.mp4", over.stream))).toMatchObject({ _tag: "TooLarge", reason: "big.mp4 is over 50 MB" })
      expect(over.read.chunks).toBe(51)
      expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([])
      const { id } = yield* uploads.stage("ok.mp4", chunks(MAX_ATTACHMENT_BYTES / MB, MB).stream)
      expect((yield* uploads.find(id))!.bytes).toBe(MAX_ATTACHMENT_BYTES)
    }).pipe(Effect.scoped))

  it.effect("refuses an upload once those waiting would pass 500 MB together", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      fs.mkdirSync(dir, { recursive: true })
      writeSparse(dir, "01ARZ3NDEKTSV4RRFFQ69G5FAV.mp4", Drafts.MAX_STAGED_BYTES - 2)
      yield* uploads.stage("fits.txt", Stream.make(new Uint8Array(2)))
      expect(yield* Effect.flip(uploads.stage("one-more.txt", Stream.make(new Uint8Array(1))))).toMatchObject({ _tag: "TooLarge" })
    }).pipe(Effect.scoped))

  it.effect("sweeps uploads a day after they were written, before each new one", () =>
    Effect.gen(function* () {
      const { uploads } = yield* setup
      yield* TestClock.setTime(Date.now())
      const { id: old } = yield* uploads.stage("old.png", Stream.make(new Uint8Array([1])))
      const { id: fresh } = yield* uploads.stage("fresh.png", Stream.make(new Uint8Array([1])))
      const aged = (Date.now() - Drafts.UPLOAD_TTL_MS - 1000) / 1000
      fs.utimesSync((yield* uploads.find(old))!.file, aged, aged)
      expect(yield* uploads.sweep).toBe(1)
      expect(yield* uploads.find(old)).toBeNull()
      expect(yield* uploads.find(fresh)).not.toBeNull()
      yield* TestClock.adjust(Drafts.UPLOAD_TTL_MS + 60_000)
      yield* uploads.stage("next.png", Stream.make(new Uint8Array([1])))
      expect(yield* uploads.find(fresh)).toBeNull()
    }).pipe(Effect.scoped))
})
