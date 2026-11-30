import { describe, expect, it } from "vitest"
import { authorName } from "./author.ts"

const actors = {
  me: { id: "me", kind: "human", name: "Lucas", client: null, color: "#000", createdAt: 1 },
  t3: { id: "t3", kind: "agent", name: "Claude Code · T3 Code", client: "Claude Code · T3 Code", color: "#000", createdAt: 1 },
  old: { id: "old", kind: "agent", name: "cello-builder", client: "Claude Code", color: "#000", createdAt: 1 },
} as const

describe("authorName (CEL-232)", () => {
  it("is You for the human, the source for an agent, and the stored name for an old actor", () => {
    expect(authorName({ actors }, "me")).toBe("You")
    expect(authorName({ actors }, "t3")).toBe("Claude Code · T3 Code")
    expect(authorName({ actors }, "old")).toBe("cello-builder")
    expect(authorName({ actors }, "gone")).toBe("Someone")
  })
})
