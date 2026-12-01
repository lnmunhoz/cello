// What a comment or a page may carry: the file types in @cello/text/attachment, up to 50 MB, uploaded first.
import * as path from "node:path"
import type { AttachmentKind } from "@cello/contract/entities"
import { Invalid } from "@cello/contract/errors"
import type { UploadedFile } from "@cello/contract/rpcs"
import { ACCEPTED, classify, MAX_ATTACHMENT_BYTES } from "@cello/text/attachment"
import * as Effect from "effect/Effect"
import type { Staged } from "../upload/drafts.ts"

export { ACCEPTED, classify, MAX_ATTACHMENT_BYTES }

/** A file to store, checked before anything is written. */
export interface CheckedFile {
  /** Its path on the CLI's machine: what the markdown links. */
  readonly path: string
  /** The path's last part. */
  readonly name: string
  /** The upload holding its bytes (Uploads), copied in and then released. */
  readonly upload: string
  /** The upload's file in the assets folder. */
  readonly source: string
  readonly caption: string
  readonly kind: Exclude<AttachmentKind, "link">
  readonly mime: string
  readonly bytes: number
}

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

/**
 * A file the CLI uploaded: an absolute path of an accepted type (its name and type come from the path), and an
 * upload this server made with the same extension, within the size limit (its bytes come from the upload).
 */
export const checkFile = (
  find: (id: string) => Effect.Effect<Staged | null>,
  file: UploadedFile & { readonly caption?: string | undefined },
): Effect.Effect<CheckedFile, Invalid> =>
  Effect.gen(function* () {
    const fail = (reason: string) => Effect.fail(new Invalid({ field: "files", reason }))
    if (!path.isAbsolute(file.path)) return yield* fail(`${file.path} isn't an absolute path`)
    const name = path.basename(file.path)
    const type = classify(name)
    if (type === null) return yield* fail(`${name} isn't an image, a video or a text file (accepted: ${ACCEPTED})`)
    const staged = yield* find(file.upload)
    if (staged === null) return yield* fail(`upload ${file.upload} for ${name} isn't there (used, more than a day old, or never made); run the command again`)
    if (staged.ext !== path.extname(name).toLowerCase()) return yield* fail(`upload ${file.upload} isn't ${name}: it was uploaded as a ${staged.ext} file`)
    if (staged.bytes > MAX_ATTACHMENT_BYTES) return yield* fail(`${name} is ${megabytes(staged.bytes)}; the limit is ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`)
    return { path: file.path, name, upload: file.upload, source: staged.file, caption: file.caption?.trim() ?? "", ...type, bytes: staged.bytes }
  })
