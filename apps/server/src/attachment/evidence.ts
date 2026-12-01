// What a comment or a page may carry: the file types in @cello/text/attachment, up to 50 MB, uploaded first.
import * as path from "node:path"
import type { AttachmentKind } from "@cello/contract/entities"
import { Invalid } from "@cello/contract/errors"
import type { UploadedFile } from "@cello/contract/rpcs"
import { ACCEPTED, classify, MAX_ATTACHMENT_BYTES, megabytes } from "@cello/text/attachment"
import * as Effect from "effect/Effect"
import type { Uploads } from "../upload/Uploads.ts"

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

/** The first value whose key an earlier one has, or undefined. */
export const repeated = <A>(values: ReadonlyArray<A>, key: (a: A) => string): A | undefined =>
  values.find((v, i) => values.findIndex((w) => key(w) === key(v)) !== i)

/**
 * The files a page or comment names, checked and their uploads claimed, inside its command: an absolute path of
 * an accepted type (its name and type come from the path), and an upload this server made with the same
 * extension, within the size limit (its bytes come from the upload), each named once. Each upload claimed goes
 * into `held` (Uploads.holding) as soon as it's claimed, so a check failing after it gives it back.
 */
export const checkFiles = (
  uploads: Uploads["Service"],
  files: ReadonlyArray<UploadedFile & { readonly caption?: string | undefined }>,
  held: Array<string>,
): Effect.Effect<ReadonlyArray<CheckedFile>, Invalid> =>
  Effect.gen(function* () {
    const fail = (reason: string) => Effect.fail(new Invalid({ field: "files", reason }))
    const twice = repeated(files, (f) => f.upload)
    if (twice !== undefined) return yield* fail(`upload ${twice.upload} is named twice`)
    const checked: Array<CheckedFile> = []
    for (const file of files) {
      if (!path.isAbsolute(file.path)) return yield* fail(`${file.path} isn't an absolute path`)
      const name = path.basename(file.path)
      const type = classify(name)
      if (type === null) return yield* fail(`${name} isn't an image, a video or a text file (accepted: ${ACCEPTED})`)
      const staged = yield* uploads.claim(file.upload)
      if (staged === null) return yield* fail(`upload ${file.upload} for ${name} isn't there (used, more than a day old, or never made); run the command again`)
      held.push(staged.id)
      if (staged.ext !== path.extname(name).toLowerCase()) return yield* fail(`upload ${file.upload} isn't ${name}: it was uploaded as a ${staged.ext} file`)
      if (staged.bytes > MAX_ATTACHMENT_BYTES) return yield* fail(`${name} is ${megabytes(staged.bytes)}; the limit is ${megabytes(MAX_ATTACHMENT_BYTES)}`)
      checked.push({ path: file.path, name, upload: file.upload, source: staged.file, caption: file.caption?.trim() ?? "", ...type, bytes: staged.bytes })
    }
    return checked
  })
