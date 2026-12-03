// Files attached to a chat message (CEL-245): the desktop app saved each in CELLO_CHAT_DIR/files (apps/desktop's
// chatFiles.ts). The model sees images and PDFs as content blocks, and every file in an `<attachments>` block that
// gives its path, which task_comment's and doc_publish's `files` take to put it on a task or a page. A reopened
// thread reads the block back for the message's file chips.
import * as fs from "node:fs"
import * as path from "node:path"
import type { AttachedFile, ChatFileInfo } from "@cello/domain/chat"
import { isRecord } from "@cello/domain/record"
import { plain } from "./boardContext.ts"

/** The largest image the model is shown: the API refuses one whose base64 is over 5 MB. */
export const MAX_SEEN_IMAGE = Math.floor((5 * 1024 * 1024 * 3) / 4) - 1024
/** The largest PDF it's shown, and all of a message's shown files together: a request is at most 32 MB. */
export const MAX_SEEN_PDF = 20 * 1024 * 1024
export const MAX_SEEN_TOTAL = 20 * 1024 * 1024

type ImageType = "image/png" | "image/jpeg" | "image/gif" | "image/webp"

/** What the bytes are, by how they start: the API checks a block's type against its bytes, so the name's type isn't trusted. */
export const sniff = (bytes: Uint8Array): { readonly kind: "image"; readonly type: ImageType } | { readonly kind: "pdf" } | null => {
  const starts = (...b: number[]) => b.every((x, i) => bytes[i] === x)
  const ascii = (at: number, text: string) => Buffer.from(text, "latin1").every((c, i) => bytes[at + i] === c)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { kind: "image", type: "image/png" }
  if (starts(0xff, 0xd8, 0xff)) return { kind: "image", type: "image/jpeg" }
  if (ascii(0, "GIF8")) return { kind: "image", type: "image/gif" }
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return { kind: "image", type: "image/webp" }
  if (ascii(0, "%PDF-")) return { kind: "pdf" }
  return null
}

/** A file of the message, and the bytes the model is shown of it (the smaller copy of an image when there is one). */
export interface Loaded {
  readonly file: AttachedFile
  readonly seen: Uint8Array | null
}

/** Reads what the model can be shown of each file from `dir`; a file it can't see, or that's gone, is only listed. */
export const loadFiles = (dir: string, files: ReadonlyArray<AttachedFile>): Loaded[] => {
  let total = 0
  return files.map((file) => {
    const inside = (from: string) => {
      const full = path.resolve(dir, from)
      return full.startsWith(path.resolve(dir) + path.sep) ? full : null
    }
    const at = inside(file.view ?? file.path)
    let bytes: Uint8Array | null = null
    try {
      if (at !== null && fs.statSync(at).size <= MAX_SEEN_PDF) bytes = fs.readFileSync(at)
    } catch {
      bytes = null
    }
    const kind = bytes === null ? null : sniff(bytes)
    const fits = bytes !== null && kind !== null && bytes.byteLength <= (kind.kind === "image" ? MAX_SEEN_IMAGE : MAX_SEEN_PDF) && total + bytes.byteLength <= MAX_SEEN_TOTAL
    if (!fits) return { file, seen: null }
    total += bytes!.byteLength
    return { file, seen: bytes }
  })
}

type Block =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly source: { readonly type: "base64"; readonly media_type: ImageType; readonly data: string } }
  | { readonly type: "document"; readonly source: { readonly type: "base64"; readonly media_type: "application/pdf"; readonly data: string }; readonly title: string }

const OPEN = "<attachments>"
const CLOSE = "</attachments>"
const NOTE =
  'Files Lucas attached to this message. "shown": you can see it above. To put one on a task or a page, pass {"path": its path} in task_comment\'s or doc_publish\'s files; a comment takes images only.'

/** The `<attachments>` block: each file's name (plain), type, size and path, and whether the model was shown it. */
export const attachmentsBlock = (files: ReadonlyArray<Loaded>): string =>
  [OPEN, NOTE, JSON.stringify(files.map(({ file, seen }) => ({ name: plain(file.name), type: plain(file.type), bytes: file.size, path: file.path, shown: seen !== null }))), CLOSE].join("\n")

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

/** A user message's content: its text, then each file the model can see, then the list of all of them. */
export const messageContent = (text: string, files: ReadonlyArray<Loaded>): string | Block[] => {
  if (files.length === 0) return text
  const seen = files.flatMap(({ file, seen }): Block[] => {
    const kind = seen === null ? null : sniff(seen)
    if (seen === null || kind === null) return []
    return kind.kind === "image"
      ? [{ type: "image", source: { type: "base64", media_type: kind.type, data: base64(seen) } }]
      : [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: base64(seen) }, title: plain(file.name) }]
  })
  return [{ type: "text", text }, ...seen, { type: "text", text: attachmentsBlock(files) }]
}

/** The files an `<attachments>` block lists, as chips; null for text that isn't one. */
export const filesInBlock = (text: string): ChatFileInfo[] | null => {
  if (!text.startsWith(`${OPEN}\n`) || !text.trimEnd().endsWith(CLOSE)) return null
  const json = text.trimEnd().slice(OPEN.length, -CLOSE.length).trim().split("\n").pop() ?? ""
  try {
    const list: unknown = JSON.parse(json)
    if (!Array.isArray(list)) return null
    return list.flatMap((f) =>
      isRecord(f) && typeof f.name === "string" && typeof f.type === "string" && typeof f.bytes === "number" ? [{ name: f.name, type: f.type, size: f.bytes }] : []
    )
  } catch {
    return null
  }
}
