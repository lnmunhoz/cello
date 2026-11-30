// How `cello task get` prints a comment's screenshots, and how `cello task react` quotes a comment.
import * as path from "node:path"
import type { Attachment, Comment } from "@cello/contract/entities"
import { describe, expect, it } from "vitest"
import { commentScreenshots, commentStart, commentText, REACTION_QUOTE } from "./comments.ts"

const screenshot = (id: string, name: string): Attachment => ({
  id, taskId: "task-1", kind: "image", name, url: null, caption: "", mime: "image/png", bytes: 10, hasPoster: false, actorId: "human", createdAt: 1, deletedAt: null,
})
const comment = (body: string, attachments: Attachment[] = []): Comment => ({
  id: "c1", taskId: "task-1", body, actorId: "human", createdAt: 1, updatedAt: 1, deletedAt: null, attachments,
})

describe("a comment's screenshots", () => {
  it("are saved under the temp folder by comment, in order, keeping their kind of file", () => {
    expect(commentScreenshots(comment("x", [screenshot("f1", "image.PNG"), screenshot("f2", "drop.webp")])).map(({ attachment, file }) => [attachment.id, file])).toEqual([
      ["f1", path.join("cello-comments", "c1", "1.png")],
      ["f2", path.join("cello-comments", "c1", "2.webp")],
    ])
  })

  it("follow the words as the files they were saved to; one not saved shows where the server serves it", () => {
    const files = new Map([["f1", "/tmp/cello-comments/c1/1.png"]])
    expect(commentText(comment("Like this", [screenshot("f1", "a.png"), screenshot("f2", "b.png")]), files)).toBe(
      "Like this\nScreenshot: /tmp/cello-comments/c1/1.png\nScreenshot: /attachments/f2",
    )
    expect(commentText(comment("", [screenshot("f1", "a.png")]), files)).toBe("Screenshot: /tmp/cello-comments/c1/1.png")
  })
})

describe("commentStart", () => {
  it("is the comment on one line, cut at REACTION_QUOTE characters", () => {
    expect(commentStart("Looks\n\ngood  to me")).toBe("Looks good to me")
    expect(commentStart("x".repeat(REACTION_QUOTE + 5))).toBe(`${"x".repeat(REACTION_QUOTE)}…`)
  })
})
