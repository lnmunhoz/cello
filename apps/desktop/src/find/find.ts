// Find in page (CEL-203): ⌘F opens a small bar over the board, or over the panel's page when it has
// focus, and searches that page's text with Electron's findInPage. The rules are here, pure; FindBar.ts
// applies them.
import type { Rect } from "../window/layout.ts"
import type { KeyInput } from "../window/layout.ts"

export type FindKey = "open" | "next" | "previous"
export type FindDirection = "next" | "previous"

/**
 * ⌘F opens the bar (Ctrl+F elsewhere), ⌘G and ⇧⌘G step through the matches, as in Safari and Chrome.
 * Ctrl+⌘F stays full screen's. The letter typed decides on Latin layouts (Colemak's F key types "t",
 * and ⌘T isn't find); the key's position only for layouts without Latin letters (Cyrillic).
 */
export const findShortcut = (input: KeyInput, platform: string): FindKey | null => {
  const mod = platform === "darwin" ? input.meta && !input.control : input.control && !input.meta
  if (input.type !== "keyDown" || !mod || input.alt) return null
  const typed = input.key.toLowerCase()
  const letter = /^[a-z]$/.test(typed) ? typed : input.code === "KeyF" ? "f" : input.code === "KeyG" ? "g" : typed
  if (letter === "f" && !input.shift) return "open"
  if (letter === "g") return input.shift ? "previous" : "next"
  return null
}

export const FIND_BAR_SIZE = { width: 360, height: 44 } as const
/** The bar's corners, on the view itself (find.html draws its border with the same radius). */
export const FIND_BAR_RADIUS = 10

/** The bar's surface: find.html's --surface, which the view is painted with so its corners match. */
export const findBarBackground = (dark: boolean): string => (dark ? "#1b1b1e" : "#ffffff")
const MARGIN = { top: 8, right: 12 } as const

/** The bar floats at the top right of the view it searches, inside it even when that view is narrow. */
export const findBarBounds = (view: Rect): Rect => {
  const width = Math.min(FIND_BAR_SIZE.width, Math.max(0, view.width - MARGIN.right * 2))
  return { x: view.x + view.width - width - MARGIN.right, y: view.y + MARGIN.top, width, height: FIND_BAR_SIZE.height }
}

/**
 * What findInPage is asked: a new search (`findNext: true`, Electron's name for it) when the text
 * changed, else a step to the next or previous match of the same search.
 */
export const findOptions = (query: { readonly text: string; readonly previous: string | null; readonly direction: FindDirection }) => ({
  forward: query.direction === "next",
  findNext: query.text !== query.previous,
})

export interface FindMatches {
  readonly active: number
  readonly matches: number
}

/** The count beside the field: "3 of 12", "No results", or nothing before a search. */
export const matchLabel = (found: FindMatches | null): string => {
  if (!found) return ""
  if (found.matches === 0) return "No results"
  return `${found.active} of ${found.matches}`
}
