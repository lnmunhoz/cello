import { describe, expect, it } from "vitest"
import { megabytes } from "@cello/text/attachment"
import { classify, MAX_ATTACHMENT_BYTES } from "./evidence.ts"

describe("classify", () => {
  it.each([
    ["shot.png", "image", "image/png"],
    ["Shot.JPG", "image", "image/jpeg"],
    ["anim.gif", "image", "image/gif"],
    ["pic.webp", "image", "image/webp"],
    ["demo.mp4", "video", "video/mp4"],
    ["demo.webm", "video", "video/webm"],
    ["demo.mov", "video", "video/quicktime"],
    ["tests.txt", "file", "text/plain; charset=utf-8"],
    ["server.log", "file", "text/plain; charset=utf-8"],
    ["notes.md", "file", "text/markdown; charset=utf-8"],
    ["session.cast", "file", "application/x-asciicast"],
    ["report.json", "file", "application/json"],
    ["changes.diff", "file", "text/plain; charset=utf-8"],
    ["Fix.PATCH", "file", "text/plain; charset=utf-8"],
  ])("%s is %s (%s)", (name, kind, mime) => {
    expect(classify(name)).toEqual({ kind, mime })
  })

  it("refuses anything that isn't an image, a video or text", () => {
    for (const name of ["page.html", "logo.svg", "tool.exe", "archive.zip", "noextension", "a.constructor", "a.__proto__", "a.toString"]) {
      expect(classify(name)).toBeNull()
    }
  })

  it("caps files at 50 MB", () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(50 * 1024 * 1024)
    expect(megabytes(MAX_ATTACHMENT_BYTES)).toBe("50 MB")
    expect(megabytes(1.5 * 1024 * 1024)).toBe("1.5 MB")
  })
})
