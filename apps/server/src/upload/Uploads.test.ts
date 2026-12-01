// The CLI's uploads (CEL-237): stored under a new id with only the name's extension, counted as they arrive so
// an oversized body stops being read, capped all together, claimed only by an id this store made and by one
// command at a time, and swept a day after the upload unless a command holds them.
import * as fs from "node:fs"
import * as path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"
import * as AssetStore from "../attachment/AssetStore.ts"
import { writeSparse } from "../testing/media.ts"
import { tempDataDir } from "../testing/tempDir.ts"
import * as Uploads from "./Uploads.ts"

const MB = 1024 * 1024

const setup = Effect.gen(function* () {
  const assets = AssetStore.make({ dir: path.join(yield* tempDataDir, "assets") })
  return { assets, uploads: Uploads.makeUploads(assets), dir: assets.resolve(Uploads.UPLOADS_DIR) }
})

const filesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])

/** `count` chunks of `size` bytes, counting how many were read. */
const chunks = (count: number, size: number) => {
  const read = { chunks: 0 }
  const stream = Stream.fromIterable(Array.from({ length: count }, () => new Uint8Array(size))).pipe(Stream.tap(() => Effect.sync(() => read.chunks++)))
  return { stream, read }
}

describe("Uploads", () => {
  it.effect("stores the bytes under a new id with the name's extension; one claim at a time holds them until released", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      const { id } = yield* uploads.stage("../../Shot.PNG", Stream.make(new Uint8Array([1, 2]), new Uint8Array([3])))
      expect(fs.readdirSync(dir)).toEqual([`${id}.png`])
      expect(yield* uploads.claim(id)).toEqual({ id, file: path.join(dir, `${id}.png`), ext: ".png", bytes: 3 })
      // A second command naming the same upload doesn't get it while the first holds it.
      expect(yield* uploads.claim(id)).toBeNull()
      yield* uploads.unclaim([id])
      expect(yield* uploads.claim(id)).not.toBeNull()
      yield* uploads.release([id])
      expect(filesIn(dir)).toEqual([])
      expect(yield* uploads.claim(id)).toBeNull()
    }).pipe(Effect.scoped))

  it.effect("refuses a type the board doesn't store, and finds nothing for an id it didn't make", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      expect(yield* Effect.flip(uploads.stage("page.html", Stream.make(new Uint8Array([1]))))).toMatchObject({ _tag: "Invalid", field: "name" })
      expect(yield* Effect.flip(uploads.stage("", Stream.make(new Uint8Array([1]))))).toMatchObject({ _tag: "Invalid" })
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, "mine.png"), "x")
      for (const id of ["mine", "../../cello.db", "01ARZ3NDEKTSV4RRFFQ69G5FAV/../x", "01ARZ3NDEKTSV4RRFFQ69G5FAV"]) expect(yield* uploads.claim(id)).toBeNull()
    }).pipe(Effect.scoped))

  it.effect("stops reading at 50 MB and keeps nothing; exactly 50 MB is fine", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      const over = chunks(60, MB)
      expect(yield* Effect.flip(uploads.stage("big.mp4", over.stream))).toMatchObject({ _tag: "TooLarge", reason: "big.mp4 is over 50 MB" })
      expect(over.read.chunks).toBe(51)
      expect(filesIn(dir)).toEqual([])
      const { id } = yield* uploads.stage("ok.mp4", chunks(MAX_ATTACHMENT_BYTES / MB, MB).stream)
      expect((yield* uploads.claim(id))!.bytes).toBe(MAX_ATTACHMENT_BYTES)
    }).pipe(Effect.scoped))

  it.effect("refuses an upload once those waiting would pass 500 MB together", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      fs.mkdirSync(dir, { recursive: true })
      writeSparse(dir, "01ARZ3NDEKTSV4RRFFQ69G5FAV.mp4", Uploads.MAX_STAGED_BYTES - 2)
      yield* uploads.stage("fits.txt", Stream.make(new Uint8Array(2)))
      expect(yield* Effect.flip(uploads.stage("one-more.txt", Stream.make(new Uint8Array(1))))).toMatchObject({ _tag: "TooLarge" })
    }).pipe(Effect.scoped))

  // Each upload counts the bytes the others are still receiving, so two at once can't pass the cap together.
  it.effect("counts uploads still arriving against the 500 MB, so two at once can't pass it together", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      fs.mkdirSync(dir, { recursive: true })
      writeSparse(dir, "01ARZ3NDEKTSV4RRFFQ69G5FAV.mp4", Uploads.MAX_STAGED_BYTES - 10)
      const firstChunkRead = yield* Deferred.make<void>()
      const finish = yield* Deferred.make<void>()
      // The first sends 6 bytes, then waits; the second sends 6 while the first is still arriving.
      // The stream is pulled, so asking for what follows the first chunk means that chunk has been counted.
      const slow = Stream.make(new Uint8Array(6)).pipe(
        Stream.concat(Stream.fromEffect(Effect.andThen(Deferred.succeed(firstChunkRead, undefined), Deferred.await(finish))).pipe(Stream.drain)),
      )
      const first = yield* Effect.forkChild(uploads.stage("first.txt", slow))
      yield* Deferred.await(firstChunkRead)
      expect(yield* Effect.flip(uploads.stage("second.txt", Stream.make(new Uint8Array(6))))).toMatchObject({ _tag: "TooLarge" })
      yield* Deferred.succeed(finish, undefined)
      yield* Fiber.join(first)
      // Once the first is in, what's left fits.
      yield* uploads.stage("third.txt", Stream.make(new Uint8Array(4)))
      expect(filesIn(dir)).toHaveLength(3)
    }).pipe(Effect.scoped))

  it.effect("sweeps uploads a day after they were written, before each new one", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      yield* TestClock.setTime(Date.now())
      const { id: old } = yield* uploads.stage("old.png", Stream.make(new Uint8Array([1])))
      const { id: fresh } = yield* uploads.stage("fresh.png", Stream.make(new Uint8Array([1])))
      const aged = (Date.now() - Uploads.UPLOAD_TTL_MS - 1000) / 1000
      fs.utimesSync(path.join(dir, `${old}.png`), aged, aged)
      expect(yield* uploads.sweep()).toBe(1)
      expect(filesIn(dir)).toEqual([`${fresh}.png`])
      yield* TestClock.adjust(Uploads.UPLOAD_TTL_MS + 60_000)
      const { id: next } = yield* uploads.stage("next.png", Stream.make(new Uint8Array([1])))
      expect(filesIn(dir)).toEqual([`${next}.png`])
    }).pipe(Effect.scoped))

  it.effect("the sweep leaves a stale upload alone while a command holds it, so the command can still read it", () =>
    Effect.gen(function* () {
      const { uploads, dir } = yield* setup
      yield* TestClock.setTime(Date.now())
      const { id } = yield* uploads.stage("old.png", Stream.make(new Uint8Array([1])))
      const staged = (yield* uploads.claim(id))!
      yield* TestClock.adjust(Uploads.UPLOAD_TTL_MS + 60_000)
      expect(yield* uploads.sweep()).toBe(0)
      expect(fs.readFileSync(staged.file)).toEqual(Buffer.from([1]))
      // Given back unused, it's stale and goes.
      yield* uploads.unclaim([id])
      expect(yield* uploads.sweep()).toBe(1)
      expect(filesIn(dir)).toEqual([])
    }).pipe(Effect.scoped))
})
