import { describe, expect, it } from "vitest"
import { FILES_ONLY_TEXT, filesField, messageText, nameOf, refusal, VIEW_EDGE, viewSize } from "./chatFiles.ts"

describe("chat composer files (CEL-245)", () => {
  it("refuses an 11th file, an empty one and one over 50 MB, saying which", () => {
    expect(refusal({ name: "a.png", size: 10 }, 0)).toBeNull()
    expect(refusal({ name: "a.png", size: 10 }, 10)).toBe("A message takes up to 10 files")
    expect(refusal({ name: "a.png", size: 0 }, 0)).toBe("a.png is empty")
    expect(refusal({ name: "big.mov", size: 50 * 1024 * 1024 + 1 }, 0)).toBe("big.mov is over 50 MB")
  })

  it("names a pasted image by its type, and keeps a real name", () => {
    expect(nameOf({ name: "image.png", type: "image/png" })).toBe("screenshot.png")
    expect(nameOf({ name: "", type: "image/jpeg" })).toBe("screenshot.jpg")
    expect(nameOf({ name: "demo.mov", type: "video/quicktime" })).toBe("demo.mov")
  })

  it("makes a smaller copy only of an image too big for the model, keeping its shape", () => {
    expect(viewSize(1200, 800, 500_000)).toBeNull()
    expect(viewSize(3136, 1568, 500_000)).toEqual({ width: VIEW_EDGE, height: 784 })
    expect(viewSize(800, 600, 4 * 1024 * 1024)).toEqual({ width: 800, height: 600 })
  })

  it("a message of only files says so; nothing to send is empty", () => {
    expect(messageText(" hi ", ["f1"])).toBe("hi")
    expect(messageText("  ", ["f1"])).toBe(FILES_ONLY_TEXT)
    expect(messageText("", [])).toBe("")
    expect(filesField([])).toEqual({})
    expect(filesField(["f1"])).toEqual({ files: ["f1"] })
  })
})
