import { describe, expect, it } from "vitest"
import { FIND_BAR_SIZE, findBarBackground, findBarBounds, findOptions, findShortcut, matchLabel } from "./find.ts"

const key = (over: Partial<Parameters<typeof findShortcut>[0]>) => ({
  type: "keyDown",
  key: "f",
  code: "KeyF",
  meta: false,
  control: false,
  alt: false,
  shift: false,
  ...over,
})

describe("findShortcut", () => {
  it("opens with ⌘F on macOS and Ctrl+F elsewhere", () => {
    expect(findShortcut(key({ meta: true }), "darwin")).toBe("open")
    expect(findShortcut(key({ control: true }), "linux")).toBe("open")
  })

  it("leaves Ctrl+⌘F to full screen, and plain F to the page", () => {
    expect(findShortcut(key({ meta: true, control: true }), "darwin")).toBeNull()
    expect(findShortcut(key({}), "darwin")).toBeNull()
    expect(findShortcut(key({ control: true }), "darwin")).toBeNull()
  })

  it("goes to the next match with ⌘G and the previous with ⇧⌘G", () => {
    expect(findShortcut(key({ key: "g", code: "KeyG", meta: true }), "darwin")).toBe("next")
    expect(findShortcut(key({ key: "G", code: "KeyG", meta: true, shift: true }), "darwin")).toBe("previous")
  })

  it("matches by key position for other layouts, and only on key down", () => {
    expect(findShortcut(key({ key: "ф", meta: true }), "darwin")).toBe("open")
    // Colemak: the F key types "t" and ⌘T stays ⌘T; the key that types "f" (on E) finds.
    expect(findShortcut(key({ key: "t", code: "KeyF", meta: true }), "darwin")).toBeNull()
    expect(findShortcut(key({ key: "f", code: "KeyE", meta: true }), "darwin")).toBe("open")
    expect(findShortcut(key({ type: "keyUp", meta: true }), "darwin")).toBeNull()
  })
})

describe("findBarBounds", () => {
  it("sits at the top right of the view it searches", () => {
    expect(findBarBounds({ x: 0, y: 0, width: 1200, height: 800 })).toEqual({
      x: 1200 - FIND_BAR_SIZE.width - 12,
      y: 8,
      ...FIND_BAR_SIZE,
    })
  })

  it("follows the panel's page, and shrinks to fit a narrow one", () => {
    const bounds = findBarBounds({ x: 900, y: 40, width: 320, height: 700 })
    expect(bounds.y).toBe(48)
    expect(bounds.x).toBeGreaterThanOrEqual(900)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(900 + 320)
  })
})

describe("findOptions", () => {
  it("starts a new search when the text changed, and steps through matches when it didn't", () => {
    expect(findOptions({ text: "spec", previous: null, direction: "next" })).toEqual({ forward: true, findNext: true })
    expect(findOptions({ text: "spec", previous: "spe", direction: "next" })).toEqual({ forward: true, findNext: true })
    expect(findOptions({ text: "spec", previous: "spec", direction: "next" })).toEqual({ forward: true, findNext: false })
    expect(findOptions({ text: "spec", previous: "spec", direction: "previous" })).toEqual({ forward: false, findNext: false })
  })
})

describe("matchLabel", () => {
  it("counts the matches, says when there are none, and says nothing before a search", () => {
    expect(matchLabel({ active: 3, matches: 12 })).toBe("3 of 12")
    expect(matchLabel({ active: 0, matches: 0 })).toBe("No results")
    expect(matchLabel(null)).toBe("")
  })
})

describe("findBarBackground", () => {
  it("is the bar's own surface in each theme, never see-through (a view's see-through corners show black)", () => {
    expect(findBarBackground(false)).toBe("#ffffff")
    expect(findBarBackground(true)).toBe("#1b1b1e")
  })
})
