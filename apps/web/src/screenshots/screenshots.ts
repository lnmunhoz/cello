// Screenshots Lucas pastes (⌘V) or drops while he writes: into his answers to an ask (CEL-47) and into a
// task's comment box (CEL-73). Each is uploaded as soon as it lands, to the server's upload route for
// that box, which answers with the stored draft attachment; sending names the drafts by id.
import type { Attachment } from "@cello/contract/entities"
import { isRecord } from "@cello/domain/record"
import * as Predicate from "effect/Predicate"

/** The image types Lucas can paste or drop (the server accepts the same), and the extension for a nameless one. */
export const SCREENSHOT_TYPES = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"],
])
export const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024

/** The pasted or dropped files to upload, each with a name the server can type; what's left out, and why. */
export const screenshotsFrom = (
  list: ReadonlyArray<{ readonly name: string; readonly type: string; readonly size: number }>,
) => {
  const accepted: Array<{ index: number; name: string }> = []
  const refused: string[] = []
  list.forEach((file, index) => {
    const ext = SCREENSHOT_TYPES.get(file.type)
    if (ext === undefined) refused.push(`${file.name || "That file"} isn't a PNG, JPEG, GIF or WebP image`)
    else if (file.size > MAX_SCREENSHOT_BYTES) refused.push(`${file.name || "That image"} is over 20 MB`)
    else accepted.push({ index, name: /\.[a-z0-9]+$/i.test(file.name) ? file.name : `${file.name || "screenshot"}${ext}` })
  })
  return { accepted, refused }
}

/** Where a task's comment box uploads its screenshots. */
export const uploadUrl = (taskId: string): string => `/tasks/${encodeURIComponent(taskId)}/uploads`

/** Uploads a pasted or dropped screenshot; the server answers with its draft attachment, or why it refused it. */
export const uploadScreenshot = async (url: string, file: Blob, name: string): Promise<Attachment> => {
  const response = await fetch(`${url}?name=${encodeURIComponent(name)}`, { method: "POST", body: file })
  const body: unknown = await response.json().catch(() => null)
  if (response.ok && isAttachment(body)) return body
  const reason = Predicate.hasProperty(body, "reason") && typeof body.reason === "string" ? body.reason : ""
  throw new Error(reason ? `${reason.charAt(0).toUpperCase()}${reason.slice(1)}.` : "The screenshot didn't upload.")
}

/** An attachment as read back from JSON: an object with an id. */
const isAttachment = (a: unknown): a is Attachment => isRecord(a) && typeof a.id === "string"

/** The attachments in a saved draft's JSON value, skipping anything that isn't one. */
export const attachmentsIn = (v: unknown): Attachment[] => (Array.isArray(v) ? v.filter(isAttachment) : [])
