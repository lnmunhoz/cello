// Files pasted, dropped or picked into the chat composer (CEL-245). Each is handed to the desktop app as it lands
// (`chat.attach`), which saves it and answers with an id; Send names the files by those ids. An image larger than
// the model needs gets a smaller JPEG copy made here, which is what the model sees; the original is what a task or
// a page gets.
import { messageOf } from "@cello/domain/error"
import { MAX_CHAT_FILE_BYTES, MAX_CHAT_FILES } from "@cello/domain/chat"
import { toast } from "@cello/ui"
import { useEffect, useRef, useState } from "react"
import type { DesktopChat } from "../lib/desktop.ts"

/** The longest edge of the image the model sees: Claude scales a larger one down to this anyway. */
export const VIEW_EDGE = 1568
/** An image this size or under, within VIEW_EDGE, goes to the model as it is. */
const VIEW_AS_IS_BYTES = 3 * 1024 * 1024
/** The images a smaller copy can be drawn from: a GIF keeps its frames as it is. */
const SCALABLE = new Set(["image/png", "image/jpeg", "image/webp"])

/** A message's words when it's only files: the schema wants words, and the thread shows these above the chips. */
export const FILES_ONLY_TEXT = "Attached files."

/** What a send says: the draft, or FILES_ONLY_TEXT when it's only files; empty when there's nothing to send. */
export const messageText = (draft: string, fileIds: ReadonlyArray<string>): string => draft.trim() || (fileIds.length > 0 ? FILES_ONLY_TEXT : "")

/** A send's files: the ids, or nothing for none. */
export const filesField = (fileIds: ReadonlyArray<string>): { readonly files?: ReadonlyArray<string> } => (fileIds.length > 0 ? { files: fileIds } : {})

/** A file in the composer: saving until the app answers with its id. `preview`: an image's object URL. */
export interface ComposerFile {
  readonly key: string
  readonly id: string | null
  readonly name: string
  readonly type: string
  readonly size: number
  readonly preview: string | null
}

/** Why a file can't be attached, or null. `count`: files already in the composer. */
export const refusal = (file: { readonly name: string; readonly size: number }, count: number): string | null => {
  if (count >= MAX_CHAT_FILES) return `A message takes up to ${MAX_CHAT_FILES} files`
  if (file.size === 0) return `${file.name || "That file"} is empty`
  if (file.size > MAX_CHAT_FILE_BYTES) return `${file.name || "That file"} is over ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB`
  return null
}

/** A pasted image has no name: one from its type, so the model and a task see shot.png, not "image". */
export const nameOf = (file: { readonly name: string; readonly type: string }): string => {
  if (file.name && file.name !== "image.png") return file.name
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg").replaceAll(/[^a-z0-9]/g, "") ?? ""
  return `screenshot${ext ? `.${ext}` : ""}`
}

/** The size of an image's smaller copy, or null when the model can see it as it is. */
export const viewSize = (width: number, height: number, bytes: number): { readonly width: number; readonly height: number } | null => {
  const scale = Math.min(1, VIEW_EDGE / Math.max(width, height))
  if (scale === 1 && bytes <= VIEW_AS_IS_BYTES) return null
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** A smaller JPEG of an image, on white (a JPEG has no transparency), or undefined when it needs none or can't be read. */
const viewOf = async (file: File): Promise<Uint8Array | undefined> => {
  if (!SCALABLE.has(file.type) || typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return undefined
  try {
    const bitmap = await createImageBitmap(file)
    const size = viewSize(bitmap.width, bitmap.height, file.size)
    if (size === null) {
      bitmap.close()
      return undefined
    }
    const canvas = new OffscreenCanvas(size.width, size.height)
    const context = canvas.getContext("2d")
    if (context === null) return undefined
    context.fillStyle = "#ffffff"
    context.fillRect(0, 0, size.width, size.height)
    context.drawImage(bitmap, 0, 0, size.width, size.height)
    bitmap.close()
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 })
    return new Uint8Array(await blob.arrayBuffer())
  } catch {
    return undefined
  }
}

/**
 * The composer's files: `attach` takes pasted, dropped or picked ones, `remove` takes one out, `clear` empties it after
 * a send. `ids`: the saved files' ids, for the send; `saving`: whether any is still on its way. Null `chat`, or an app
 * from before CEL-245: no files (`enabled` false).
 */
export const useChatFiles = (chat: DesktopChat | undefined) => {
  const [files, setFiles] = useState<ReadonlyArray<ComposerFile>>([])
  // How many are in the composer, for `attach`'s limit: kept in step after each render.
  const count = useRef(0)
  useEffect(() => {
    count.current = files.length
  }, [files.length])
  const attachTo = chat?.attach?.bind(chat)

  // Object URLs live until their file leaves the composer, or the composer does.
  const previews = useRef(new Set<string>())
  useEffect(() => () => previews.current.forEach((url) => URL.revokeObjectURL(url)), [])
  const drop = (file: ComposerFile) => {
    if (file.preview !== null) {
      URL.revokeObjectURL(file.preview)
      previews.current.delete(file.preview)
    }
  }

  const attach = (list: ReadonlyArray<File>) => {
    if (attachTo === undefined) return
    let taken = count.current
    for (const file of list) {
      const reason = refusal(file, taken)
      if (reason !== null) {
        toast.error(`${reason}.`)
        continue
      }
      taken += 1
      const key = crypto.randomUUID()
      const name = nameOf(file)
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null
      if (preview !== null) previews.current.add(preview)
      setFiles((now) => [...now, { key, id: null, name, type: file.type, size: file.size, preview }])
      void (async () => {
        try {
          const [bytes, view] = await Promise.all([file.arrayBuffer().then((b) => new Uint8Array(b)), viewOf(file)])
          const saved = await attachTo({ name, type: file.type, bytes, ...(view ? { view } : {}) })
          if (saved === null) throw new Error(`${name} couldn't be attached.`)
          setFiles((now) => now.map((f) => (f.key === key ? { ...f, id: saved.id, name: saved.name } : f)))
        } catch (error) {
          toast.error(messageOf(error))
          setFiles((now) => {
            now.filter((f) => f.key === key).forEach(drop)
            return now.filter((f) => f.key !== key)
          })
        }
      })()
    }
  }

  const remove = (key: string) =>
    setFiles((now) => {
      now.filter((f) => f.key === key).forEach(drop)
      return now.filter((f) => f.key !== key)
    })

  const clear = () =>
    setFiles((now) => {
      now.forEach(drop)
      return []
    })

  return {
    enabled: attachTo !== undefined,
    files,
    attach,
    remove,
    clear,
    ids: files.flatMap((f) => (f.id === null ? [] : [f.id])),
    saving: files.some((f) => f.id === null),
  }
}

export type ChatFiles = ReturnType<typeof useChatFiles>
