// Screenshots the human pastes or drops into a comment box while writing (CEL-73). Each is uploaded at once
// (POST /tasks/<id>/uploads) and stored as a draft attachment of its task (`answer_to = 'draft'`), with no
// event: a draft isn't board state. `answer_to` and `ask_id` are legacy names from when attachments could
// answer asks (removed in CEL-233); only 'draft' is still written to `answer_to`. Sending links the drafts
// to the comment, by id, each once. Drafts never sent are swept a week after the upload (older builds'
// drafts of answers to asks too).
//
// The CLI's files (CEL-237) are drafts too, of no task yet: the board may run on another machine than the CLI,
// so `cello doc publish` and `cello task comment --attach` upload each file first (POST /uploads?name=<file>)
// and name it by its id. Those are only files, in `<assets>/uploads/<id><ext>`, with no row: the page or comment
// that uses one copies it in and removes it. Unused ones are swept a day after the upload.
import * as fs from "node:fs"
import * as path from "node:path"
import { HumanOnly, Invalid, TooLarge } from "@cello/contract/errors"
import { Caller } from "@cello/contract/rpcs"
import { ACCEPTED, classify, MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { isId, newId } from "../persistence/ids.ts"
import { toAttachment } from "../persistence/rows.ts"
import * as AssetStore from "../attachment/AssetStore.ts"

/** The image types the human can paste. */
export const UPLOAD_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
}
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
/** How long a screenshot pasted into a comment box and never sent is kept: the box keeps its draft across reloads. */
export const COMMENT_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface Upload {
  /** The file's name as pasted or dropped ("image.png"); its extension decides the type, and only its last part is kept. */
  readonly name: string
  readonly bytes: Uint8Array
}

/** Where a draft goes: its task's comment box. */
export interface DraftOwner {
  readonly taskId: string
}

type Sql = SqlClient.SqlClient

export const make = (sql: Sql, assets: AssetStore.AssetStore["Service"], human: { readonly name: string }) => {
  /**
   * One UPDATE that picks and marks the stale drafts together, so a send that takes a draft can never
   * land between choosing it and deleting it: a draft a send took is no longer a draft by then. Only
   * the files of the rows it marked are removed.
   */
  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const stale = yield* sql<{ path: string | null }>`
      UPDATE attachments SET deleted_at = ${now}
      WHERE answer_to = 'draft' AND comment_id IS NULL AND deleted_at IS NULL AND created_at < ${now - COMMENT_DRAFT_TTL_MS}
      RETURNING path`
    yield* assets.remove(stale.flatMap((f) => (f.path === null ? [] : [f.path])))
    return stale.length
  }).pipe(Effect.orDie, Effect.withSpan("Drafts.sweep"))

  /**
   * Stores a pasted screenshot as a draft of `owner` (found after the checks: who, what type, how big).
   * Human only. The file goes to `<taskId>/<new id><ext>` in the assets folder, whatever the name says.
   */
  const store = <E>(upload: Upload, action: string, owner: Effect.Effect<DraftOwner, E>) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      if (caller.source !== null) return yield* new HumanOnly({ action, human: human.name })
      const name = path.basename(upload.name)
      const ext = path.extname(name).toLowerCase()
      const mime = UPLOAD_TYPES[ext]
      if (mime === undefined) return yield* new Invalid({ field: "file", reason: `${name} isn't a PNG, JPEG, GIF or WebP image` })
      if (upload.bytes.byteLength > MAX_UPLOAD_BYTES) {
        return yield* new Invalid({ field: "file", reason: `${name} is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` })
      }
      yield* sweep
      const { taskId } = yield* owner
      const now = yield* Clock.currentTimeMillis
      const id = newId(now)
      const relative = yield* assets.writeIn(upload.bytes, taskId, id, ext)
      yield* sql`INSERT INTO attachments (id, task_id, answer_to, kind, name, path, mime, bytes, actor_id, created_at)
        VALUES (${id}, ${taskId}, 'draft', 'image', ${name}, ${relative}, ${mime}, ${upload.bytes.byteLength}, ${caller.actorId}, ${now})`
        .pipe(Effect.onError(() => assets.remove([relative])))
      const [row] = yield* sql<Parameters<typeof toAttachment>[0]>`SELECT * FROM attachments WHERE id = ${id}`
      return toAttachment(row!)
    }).pipe(Effect.catchTag("SqlError", Effect.die))

  /**
   * Checks the ids a send names against the drafts it may use (`available`): each one of them, each
   * used once across every call on the same `used` set. Returns the ids, in order. A draft the sweep
   * removed says so, so the human knows to paste it again.
   */
  const take = (ids: ReadonlyArray<string>, available: ReadonlyArray<string>, used: Set<string>, owner: string) =>
    Effect.gen(function* () {
      for (const id of ids) {
        if (used.has(id) || !available.includes(id)) {
          const [swept] = yield* sql<{ id: string }>`
            SELECT id FROM attachments WHERE id = ${id} AND answer_to = 'draft' AND deleted_at IS NOT NULL`
          return yield* new Invalid({
            field: "attachmentIds",
            reason: swept ? "this screenshot expired; paste it again" : `screenshot ${id} isn't a draft of ${owner}, or is used twice`,
          })
        }
        used.add(id)
      }
      return ids
    }).pipe(Effect.catchTag("SqlError", Effect.die))

  return { sweep, store, take }
}

export type Drafts = ReturnType<typeof make>

// ── the CLI's uploads ───────────────────────────────────────────────────────────────────────────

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

const megabytes = (bytes: number) => `${bytes / 1024 / 1024} MB`

export class Uploads extends Context.Service<Uploads, {
  /**
   * Stores the body as an upload, counting its bytes as they arrive: over 50 MB, or over what all waiting
   * uploads may take together, it stops reading and fails. The id is new; only the extension comes from `name`.
   */
  readonly stage: <E>(name: string, body: Stream.Stream<Uint8Array, E>) => Effect.Effect<{ readonly id: string }, Invalid | TooLarge | E>
  /** The upload with this id, or null: none was made, or it was used or swept. */
  readonly find: (id: string) => Effect.Effect<Staged | null>
  /** Removes uploads once a page or comment has copied them in. */
  readonly release: (ids: ReadonlyArray<string>) => Effect.Effect<void>
  /** Removes uploads older than a day. Returns how many went. */
  readonly sweep: Effect.Effect<number>
}>()("cello/Uploads") {}

export const makeUploads = (assets: AssetStore.AssetStore["Service"]) => {
  const dir = assets.resolve(UPLOADS_DIR)
  /** The uploads waiting, with their sizes and when each was written. */
  const waiting = Effect.sync(() => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => {
        const stat = fs.statSync(path.join(dir, e.name))
        return { name: e.name, id: path.parse(e.name).name, bytes: stat.size, writtenAt: stat.mtimeMs }
      })
    } catch {
      return []
    }
  })

  const sweep = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const stale = (yield* waiting).filter((u) => u.writtenAt < now - UPLOAD_TTL_MS)
    yield* assets.remove(stale.map((u) => path.join(UPLOADS_DIR, u.name)))
    return stale.length
  }).pipe(Effect.withSpan("Uploads.sweep"))

  const stage = <E>(name: string, body: Stream.Stream<Uint8Array, E>) =>
    Effect.gen(function* () {
      const base = path.basename(name)
      if (classify(base) === null) return yield* new Invalid({ field: "name", reason: `${base} isn't an image, a video or a text file (accepted: ${ACCEPTED})` })
      yield* sweep
      const taken = (yield* waiting).reduce((total, u) => total + u.bytes, 0)
      const chunks: Uint8Array[] = []
      let bytes = 0
      yield* Stream.runForEach(body, (chunk) => {
        bytes += chunk.byteLength
        if (bytes > MAX_ATTACHMENT_BYTES) return Effect.fail(new TooLarge({ reason: `${base} is over ${megabytes(MAX_ATTACHMENT_BYTES)}` }))
        // shortcut: uploads running at the same time each see the total from before; fine for one person's CLI.
        if (taken + bytes > MAX_STAGED_BYTES) {
          return Effect.fail(new TooLarge({ reason: `uploads waiting to be used are over ${megabytes(MAX_STAGED_BYTES)}; try again once they're used or a day old` }))
        }
        chunks.push(chunk)
        return Effect.void
      })
      const id = newId(yield* Clock.currentTimeMillis)
      yield* assets.writeIn(Buffer.concat(chunks), UPLOADS_DIR, id, path.extname(base))
      return { id }
    }).pipe(Effect.withSpan("Uploads.stage"))

  const find = (id: string) =>
    Effect.gen(function* () {
      // Only an id this server made names a file: nothing else can reach outside the folder.
      if (!isId(id)) return null
      const found = (yield* waiting).find((u) => u.id === id)
      if (found === undefined) return null
      return { id, file: path.join(dir, found.name), ext: path.extname(found.name), bytes: found.bytes } satisfies Staged
    })

  const release = (ids: ReadonlyArray<string>) =>
    Effect.flatMap(waiting, (all) => assets.remove(all.filter((u) => ids.includes(u.id)).map((u) => path.join(UPLOADS_DIR, u.name))))

  return Uploads.of({ stage, find, release, sweep })
}

export const uploadsLayer = Layer.effect(Uploads, Effect.map(Effect.service(AssetStore.AssetStore), makeUploads))
