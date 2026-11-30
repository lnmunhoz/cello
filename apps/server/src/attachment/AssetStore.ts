// The files comments and pages carry, under <dataDir>/assets/: a task's in <taskId>/, a page's in
// documents/<documentId>/. Rows store paths relative to that folder.
// A failing disk is a defect, like a failing database.
import * as fs from "node:fs"
import * as path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** The folder inside the data folder that holds every stored file. */
export const ASSETS_DIR = "assets"

export class AssetStore extends Context.Service<AssetStore, {
  /** `<dataDir>/assets`. */
  readonly dir: string
  /** Size of a regular file, or null when `file` isn't one (missing, a folder, unreadable). */
  readonly sizeOf: (file: string) => Effect.Effect<number | null>
  /** Copies `source` to `<folder>/<attachmentId><ext>` and returns that relative path. */
  readonly copyIn: (source: string, folder: string, attachmentId: string) => Effect.Effect<string>
  /** Writes bytes (a screenshot pasted in the browser) to `<folder>/<attachmentId><ext>` and returns that relative path. */
  readonly writeIn: (bytes: Uint8Array, folder: string, attachmentId: string, ext: string) => Effect.Effect<string>
  /** The SHA-256 of a file, as hex: an unchanged file republished is recognized and stored once. */
  readonly hashOf: (file: string) => Effect.Effect<string>
  /** Deletes stored files (relative paths); a missing one is fine. */
  readonly remove: (files: ReadonlyArray<string>) => Effect.Effect<void>
  /** The absolute path of a stored file. */
  readonly resolve: (relative: string) => string
}>()("cello/AssetStore") {}

export interface AssetStoreOptions {
  readonly dir: string
}

/** The SHA-256 of a file as hex, read in 1 MB chunks so a long video never sits in memory whole. */
export const sha256File = (file: string): string => {
  const hasher = new Bun.CryptoHasher("sha256")
  const fd = fs.openSync(file, "r")
  try {
    const chunk = Buffer.allocUnsafe(1 << 20)
    for (let read = fs.readSync(fd, chunk); read > 0; read = fs.readSync(fd, chunk)) hasher.update(chunk.subarray(0, read))
  } finally {
    fs.closeSync(fd)
  }
  return hasher.digest("hex")
}

export const make = (options: AssetStoreOptions) => {
  const dir = options.dir
  const resolve = (relative: string) => path.join(dir, relative)

  const sizeOf = (file: string) =>
    Effect.sync(() => {
      try {
        const stat = fs.statSync(file)
        return stat.isFile() ? stat.size : null
      } catch {
        return null
      }
    })

  const copyIn = (source: string, folder: string, attachmentId: string) =>
    Effect.sync(() => {
      const relative = path.join(folder, attachmentId + path.extname(source).toLowerCase())
      fs.mkdirSync(path.join(dir, folder), { recursive: true })
      fs.copyFileSync(source, resolve(relative))
      return relative
    }).pipe(Effect.withSpan("AssetStore.copyIn"))

  const writeIn = (bytes: Uint8Array, folder: string, attachmentId: string, ext: string) =>
    Effect.sync(() => {
      const relative = path.join(folder, attachmentId + ext.toLowerCase())
      fs.mkdirSync(path.join(dir, folder), { recursive: true })
      fs.writeFileSync(resolve(relative), bytes)
      return relative
    }).pipe(Effect.withSpan("AssetStore.writeIn"))

  const hashOf = (file: string) =>
    Effect.sync(() => sha256File(file)).pipe(Effect.withSpan("AssetStore.hashOf"))

  const remove = (files: ReadonlyArray<string>) =>
    Effect.sync(() => {
      for (const file of files) fs.rmSync(resolve(file), { force: true })
    })

  return AssetStore.of({ dir, sizeOf, copyIn, writeIn, hashOf, remove, resolve })
}

export const layer = (options: AssetStoreOptions) => Layer.sync(AssetStore, () => make(options))
