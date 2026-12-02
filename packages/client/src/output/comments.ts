// How `cello task get` prints a comment: its words, then a line per screenshot naming the temp file it was
// saved to (CEL-73), so an agent can open it. `cello task react` quotes a comment's start the same way.
import type { Attachment, Comment } from "@cello/contract/entities"

/** Where the screenshots in comments were saved: attachment id → local path. */
export type SavedFiles = ReadonlyMap<string, string>

/** A screenshot to save, and the file it goes to, relative to the temp folder. */
export interface ScreenshotFile {
  readonly attachment: Attachment
  readonly file: string
}

/** ".png" from "image.PNG", like node:path's extname, lowercased; ".png" when it has none (this runs in browsers too). */
const extension = (name: string) => {
  const dot = name.lastIndexOf(".")
  return dot > 0 && dot < name.length - 1 ? name.slice(dot).toLowerCase() : ".png"
}

/** A comment's screenshots: `cello-comments/<comment id>/1.png`, `2.webp`, … */
export const commentScreenshots = (comment: Comment): ScreenshotFile[] =>
  (comment.attachments ?? []).map((attachment, i) => ({
    attachment,
    file: `cello-comments/${comment.id}/${i + 1}${extension(attachment.name)}`,
  }))

/** "Screenshot: <where it was saved>", or the path the server serves it at when it wasn't saved. */
export const screenshotLine = (a: Pick<Attachment, "id">, files: SavedFiles): string => `Screenshot: ${files.get(a.id) ?? `/attachments/${a.id}`}`

/** A comment's words, then a line per screenshot naming the file it was saved to. */
export const commentText = (comment: Comment, files: SavedFiles): string =>
  [comment.body.trim(), ...(comment.attachments ?? []).map((a) => screenshotLine(a, files))].filter((l) => l !== "").join("\n")

/** How much of the comment a reaction quotes. */
export const REACTION_QUOTE = 80

/** The start of a comment on one line: what a reaction was to (`cello task react`). */
export const commentStart = (body: string) => {
  const line = body.replaceAll(/\s+/g, " ").trim()
  return line.length <= REACTION_QUOTE ? line : `${line.slice(0, REACTION_QUOTE).trimEnd()}…`
}
