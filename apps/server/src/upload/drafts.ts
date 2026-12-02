// Screenshots the human pastes or drops into a comment box while writing (CEL-73). Each is uploaded at once
// (POST /tasks/<id>/uploads) and stored as a draft attachment of its task (`answer_to = 'draft'`), with no
// event: a draft isn't board state. `answer_to` and `ask_id` are legacy names from when attachments could
// answer asks (removed in CEL-233); only 'draft' is still written to `answer_to`. Sending links the drafts
// to the comment, by id, each once. Drafts never sent are swept a week after the upload (older builds'
// drafts of answers to asks too).
// The CLI's files are uploads (Uploads.ts).
import * as path from "node:path"
import { HumanOnly, Invalid } from "@cello/contract/errors"
import { Caller } from "@cello/contract/rpcs"
import { megabytes } from "@cello/text/attachment"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import type * as SqlClient from "effect/sql/SqlClient"
import { newId } from "../persistence/ids.ts"
import { toAttachment } from "../persistence/rows.ts"
import type * as AssetStore from "../attachment/AssetStore.ts"

/** The image types the human can paste. */
export const UPLOAD_TYPES: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
])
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
      const mime = UPLOAD_TYPES.get(ext)
      if (mime === undefined) return yield* new Invalid({ field: "file", reason: `${name} isn't a PNG, JPEG, GIF or WebP image` })
      if (upload.bytes.byteLength > MAX_UPLOAD_BYTES) {
        return yield* new Invalid({ field: "file", reason: `${name} is over ${megabytes(MAX_UPLOAD_BYTES)}` })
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
