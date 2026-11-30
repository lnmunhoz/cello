import { describe, expect, it } from "vitest"
import type { CelloEvent, StreamedEvent } from "@cello/contract/events"
import { author, eventCells } from "./format.ts"

// CEL-150: a recent event of a type a newer server added reads as `unreadable`; it prints a line saying
// so instead of failing the command. A known event reads exactly as before.
describe("eventCells", () => {
  const now = 1_700_000_100_000
  const lucas = { id: "me", name: "Lucas" }
  const historyNames = { statuses: {}, labels: {}, actors: { me: lucas } } as never
  const envelope = { ts: now, commandId: "c", actorId: "me", workspaceId: "w1", projectId: "p1", schemaVersion: 1 }
  const created = { ...envelope, seq: 5, type: "task.created" } as unknown as CelloEvent
  const unreadable = (ts?: number): StreamedEvent => ({ type: "unreadable", seq: 8, sentType: "test.from-a-newer-build", ...(ts === undefined ? {} : { ts }) })

  it("reads an event as its time and its text, and an unreadable one as its time (if any) and 'a change this version can't show'", () => {
    expect(eventCells(created, now, historyNames)).toEqual(["just now", "Lucas created the task"])
    expect(eventCells(unreadable(now - 120_000), now, historyNames)).toEqual(["2m ago", "A change this version of Cello can't show"])
    expect(eventCells(unreadable(), now, historyNames)).toEqual(["", "A change this version of Cello can't show"])
  })

  it("names an agent by the source its actor is named after", () => {
    expect(author([lucas, { id: "cc", name: "Claude Code · T3 Code" }], "cc")).toBe("Claude Code · T3 Code")
    expect(author([lucas], "gone")).toBe("Someone")
  })
})
