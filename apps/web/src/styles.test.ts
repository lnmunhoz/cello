import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

const css = readFileSync(new URL("./index.css", import.meta.url), "utf8")

describe("the app's styles", () => {
  it("times an Activity row's flash with the --motion-flash token, which reduced motion keeps", () => {
    expect(/\.activity-flash \{([^}]*)\}/.exec(css)?.[1]).toMatch(/animation-duration:\s*var\(--motion-flash\);/)
  })

  it("times the docked board's flash on a chat turn's new tasks with --motion-flash too (CEL-254)", () => {
    expect(/\.chat-flash \{([^}]*)\}/.exec(css)?.[1]).toMatch(/animation-duration:\s*var\(--motion-flash\);/)
  })
})
