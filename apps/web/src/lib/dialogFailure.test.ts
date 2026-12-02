import { describe, expect, it, vi } from "vitest"
import { follow, reportFailure } from "./dialogFailure.ts"

const seen = vi.hoisted(() => ({ toasts: [] as string[] }))
vi.mock("@cello/ui", () => ({ toast: { error: (message: string) => seen.toasts.push(message) } }))

describe("a dialog's failed save", () => {
  it("shows inside the dialog while it is open, and no toast", () => {
    seen.toasts.length = 0
    const inline: string[] = []
    reportFailure({ current: true }, (message) => inline.push(message), "M4 is taken")
    expect(inline).toEqual(["M4 is taken"])
    expect(seen.toasts).toEqual([])
  })

  it("toasts once, the same sentence, when the dialog closed before the failure came back", () => {
    seen.toasts.length = 0
    const open = { current: true }
    const inline: string[] = []
    open.current = false
    reportFailure(open, (message) => inline.push(message), "CEL is used by Cello")
    expect(inline).toEqual([])
    expect(seen.toasts).toEqual(["CEL is used by Cello"])
  })

  it("toasts when the dialog went away while still open: its page or task was left before the save failed", () => {
    seen.toasts.length = 0
    const inline: string[] = []
    const submittedIn = { current: true }
    follow(submittedIn, false) // unmounted with `open` still true
    reportFailure(submittedIn, (message) => inline.push(message), "M4 is taken")
    expect(inline).toEqual([])
    expect(seen.toasts).toEqual(["M4 is taken"])
  })

  it("belongs to the opening that submitted it: closed and opened again, the old failure toasts and the fresh dialog stays clean", () => {
    seen.toasts.length = 0
    const inline: string[] = []
    const first = { current: true }
    const second = follow(follow(first, false), true)
    expect(second).not.toBe(first)
    expect(second.current).toBe(true)
    reportFailure(first, (message) => inline.push(message), "CEL is used by Cello")
    expect(inline).toEqual([])
    expect(seen.toasts).toEqual(["CEL is used by Cello"])
    reportFailure(second, (message) => inline.push(message), "THAI is used by ThaiLookup")
    expect(inline).toEqual(["THAI is used by ThaiLookup"])
  })

  it("keeps one opening while the dialog stays open", () => {
    const opening = { current: true }
    expect(follow(opening, true)).toBe(opening)
  })
})
