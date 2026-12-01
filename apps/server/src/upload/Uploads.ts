// The CLI's files (CEL-237): the board may run on another machine than the CLI, so `cello doc publish` and
// `cello task comment --attach` upload each file first (POST /uploads?name=<file>) and name it by its id. Those
// are only files, in `<assets>/uploads/<id><ext>`, with no row. The page or comment that uses one claims it inside
// its command, copies it in, and releases it after the commit. Unused ones are swept once a day old, before each
// upload and at each daily backup check (BackupSchedule); the sweep skips a claimed one, so a file never goes
// while a command is reading it.
import * as fs from "node:fs"
import * as path from "node:path"
import { Invalid, TooLarge } from "@cello/contract/errors"
import { ACCEPTED, classify, MAX_ATTACHMENT_BYTES, megabytes } from "@cello/text/attachment"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { isId, newId } from "../persistence/ids.ts"
import * as AssetStore from "../attachment/AssetStore.ts"

/** The folder in assets/ that holds the CLI's uploads until a page or comment uses them. */
export const UPLOADS_DIR = "uploads"
/** How long an upload the CLI never used is kept: it uses each at once. */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000
/** All the uploads waiting to be used, together: past it, uploads are refused until the sweep or a use frees room. */
export const MAX_STAGED_BYTES = 500 * 1024 * 1024

/** An upload waiting to be used: its file in the assets folder and its size. */
export interface Staged {
  readonly id: string
  /** Absolute. */
  readonly file: string
  /** The extension it was uploaded with, lowercase (".png"). */
  readonly ext: string
  readonly bytes: number
}

export class Uploads extends Context.Service<Uploads, {
  /**
   * Stores the body as an upload, counting its bytes as they arrive: over 50 MB, or over what all waiting
   * uploads may take together, it stops reading and fails. The id is new; only the extension comes from `name`.
   */
  readonly stage: <E>(name: string, body: Stream.Stream<Uint8Array, E>) => Effect.Effect<{ readonly id: string }, Invalid | TooLarge | E>
  /**
   * The upload with this id, kept for the caller: the sweep and every other claim skip it until it's released
   * or unclaimed. Null: none was made, it was used or swept, or another command holds it.
   */
  readonly claim: (id: string) => Effect.Effect<Staged | null>
  /** Gives claimed uploads back, unused: the command that claimed them failed. */
  readonly unclaim: (ids: ReadonlyArray<string>) => Effect.Effect<void>
  /** Removes claimed uploads once a page or comment has copied them in and committed. */
  readonly release: (ids: ReadonlyArray<string>) => Effect.Effect<void>
  /** Removes uploads older than a day that nothing holds. Returns how many went. */
  readonly sweep: () => Effect.Effect<number>
}>()("cello/Uploads") {}

export const makeUploads = (assets: AssetStore.AssetStore["Service"]) => {
  const dir = assets.resolve(UPLOADS_DIR)
  const claimed = new Set<string>()
  /** Bytes of uploads still arriving, which count against MAX_STAGED_BYTES like the waiting ones. */
  let inFlight = 0
  /** The uploads waiting, with their sizes and when each was written. */
  const waiting = () => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
        const stat = fs.statSync(path.join(dir, e.name))
        return { name: e.name, id: path.parse(e.name).name, bytes: stat.size, writtenAt: stat.mtimeMs }
      })
    } catch {
      return []
    }
  }
  /** Removes uploads' files. Synchronous, so a claim can't land between choosing them and removing them. */
  const removeNow = (names: ReadonlyArray<string>) => {
    for (const name of names) fs.rmSync(path.join(dir, name), { force: true })
  }

  const sweep = Effect.fn("Uploads.sweep")(function* () {
    const now = yield* Clock.currentTimeMillis
    return yield* Effect.sync(() => {
      const stale = waiting().filter((u) => u.writtenAt < now - UPLOAD_TTL_MS && !claimed.has(u.id))
      removeNow(stale.map((u) => u.name))
      return stale.length
    })
  })

  const stage = Effect.fn("Uploads.stage")(function* <E>(name: string, body: Stream.Stream<Uint8Array, E>) {
    const base = path.basename(name)
    if (classify(base) === null) return yield* new Invalid({ field: "name", reason: `${base} isn't an image, a video or a text file (accepted: ${ACCEPTED})` })
    yield* sweep()
    const takenNow = () => waiting().reduce((total, u) => total + u.bytes, 0)
    const full = new TooLarge({ reason: `uploads waiting to be used are over ${megabytes(MAX_STAGED_BYTES)}; try again once they're used or a day old` })
    const taken = takenNow()
    const chunks: Uint8Array[] = []
    let bytes = 0
    const id = newId(yield* Clock.currentTimeMillis)
    yield* Stream.runForEach(body, (chunk) => {
      bytes += chunk.byteLength
      inFlight += chunk.byteLength
      if (bytes > MAX_ATTACHMENT_BYTES) return Effect.fail(new TooLarge({ reason: `${base} is over ${megabytes(MAX_ATTACHMENT_BYTES)}` }))
      // Stops reading early; `taken` may miss an upload that finished since, so the write checks again.
      if (taken + inFlight > MAX_STAGED_BYTES) return Effect.fail(full)
      chunks.push(chunk)
      return Effect.void
    }).pipe(Effect.ensuring(Effect.sync(() => (inFlight -= bytes))))
    // In one synchronous step with the write, and with this upload's bytes counted only once.
    if (takenNow() + inFlight + bytes > MAX_STAGED_BYTES) return yield* full
    yield* assets.writeIn(Buffer.concat(chunks), UPLOADS_DIR, id, path.extname(base))
    return { id }
  })

  const claim = Effect.fn("Uploads.claim")(function* (id: string) {
    return yield* Effect.sync((): Staged | null => {
      // Only an id this server made names a file: nothing else can reach outside the folder.
      if (!isId(id) || claimed.has(id)) return null
      const found = waiting().find((u) => u.id === id)
      if (found === undefined) return null
      claimed.add(id)
      return { id, file: path.join(dir, found.name), ext: path.extname(found.name), bytes: found.bytes }
    })
  })

  const unclaim = Effect.fn("Uploads.unclaim")(function* (ids: ReadonlyArray<string>) {
    yield* Effect.sync(() => ids.forEach((id) => claimed.delete(id)))
  })

  const release = Effect.fn("Uploads.release")(function* (ids: ReadonlyArray<string>) {
    yield* Effect.sync(() => {
      removeNow(waiting().filter((u) => ids.includes(u.id)).map((u) => u.name))
      ids.forEach((id) => claimed.delete(id))
    })
  })

  return Uploads.of({ stage, claim, unclaim, release, sweep })
}

/**
 * Runs a command that claims uploads, given the list it records them in: once it succeeds (committed, or a retry
 * handing back its receipt) they're released, and if it fails they're given back for the next try.
 */
export const holding = <A, E, R>(uploads: Uploads["Service"], run: (held: Array<string>) => Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const held: Array<string> = []
    return run(held).pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) ? uploads.release(held) : uploads.unclaim(held))))
  })

export const layer = Layer.effect(Uploads, Effect.map(Effect.service(AssetStore.AssetStore), makeUploads))
