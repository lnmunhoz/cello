import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { Status } from "./entities.ts"

// CEL-178 phase 0: a status category a newer server adds (an `approved` column, say) must not cost an older
// board or CLI its whole snapshot; it reads as `other`, which the board draws generically.
describe("status categories a newer server added", () => {
  const status = {
    id: "s1", workspaceId: "w1", name: "Approved", category: "later", position: "a0", color: "#10B981", hidden: false, createdAt: 1, updatedAt: 1,
  }

  it("a status with a category this build doesn't know reads as other", () => {
    expect(Schema.decodeUnknownSync(Status)(status).category).toBe("other")
  })

  it("every known category reads as itself, and encodes as itself", () => {
    for (const category of ["backlog", "unstarted", "started", "completed", "canceled"] as const) {
      const decoded = Schema.decodeUnknownSync(Status)({ ...status, category })
      expect(decoded.category).toBe(category)
      expect(Schema.encodeSync(Status)(decoded).category).toBe(category)
    }
  })
})

// CEL-234: the Needs input kind (`waiting`) is gone, and a column can be deleted.
describe("statuses after custom columns", () => {
  const status = {
    id: "s1", workspaceId: "w1", name: "Needs input", category: "waiting", position: "a0", color: "#EC4899", hidden: false, createdAt: 1, updatedAt: 1,
  }

  it("an older status or event with the waiting category reads as other", () => {
    expect(Schema.decodeUnknownSync(Status)(status).category).toBe("other")
  })

  it("a status sent before deletedAt existed reads as live; a deleted one keeps its time", () => {
    expect(Schema.decodeUnknownSync(Status)(status).deletedAt).toBeNull()
    expect(Schema.decodeUnknownSync(Status)({ ...status, category: "started", deletedAt: 5 }).deletedAt).toBe(5)
  })
})
