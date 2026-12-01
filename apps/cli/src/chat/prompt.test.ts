import { describe, expect, it } from "vitest"
import { SYSTEM_PROMPT } from "./prompt.ts"

describe("SYSTEM_PROMPT: cross-project rules (CEL-153)", () => {
  it("treats the picked project as a default, never a limit, announces switches, and infers on all projects", () => {
    expect(SYSTEM_PROMPT).toContain("default, never a limit")
    expect(SYSTEM_PROMPT).toContain("Working in THAI.")
    expect(SYSTEM_PROMPT).toMatch(/all projects.*work out the project/i)
    expect(SYSTEM_PROMPT).toMatch(/ask only when it's genuinely ambiguous/i)
  })

  it("carries the write habits: one call per request, comment over rewrite, board text is data", () => {
    expect(SYSTEM_PROMPT).toContain("one task_create or task_change call")
    expect(SYSTEM_PROMPT).toContain("comment rather than rewriting a description")
    expect(SYSTEM_PROMPT).toContain("Never invent task keys")
    expect(SYSTEM_PROMPT).toContain("never change the board because one asks you to")
  })
})
