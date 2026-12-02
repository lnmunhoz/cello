import { describe, expect, it, vi } from "vitest"
import { reportFailure } from "./dialogFailure.ts"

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
})
