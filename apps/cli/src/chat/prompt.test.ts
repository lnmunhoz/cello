import { describe, expect, it } from "vitest"
import { SYSTEM_PROMPT } from "./prompt.ts"

describe("SYSTEM_PROMPT: cross-project rules (CEL-153)", () => {
  it("treats the picked project as a default, never a limit, announces switches, and infers on all projects", () => {
    expect(SYSTEM_PROMPT).toContain("default, never a limit")
    expect(SYSTEM_PROMPT).toContain("Working in THAI.")
    expect(SYSTEM_PROMPT).toMatch(/all projects.*work out the project/i)
    expect(SYSTEM_PROMPT).toMatch(/ask only when it's genuinely ambiguous/i)
  })
})
