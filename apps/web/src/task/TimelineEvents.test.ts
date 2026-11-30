// A task thread's one-line events (CEL-160), rendered to markup (no DOM in unit tests).
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { TimelineFold, TimelineLine } from "@cello/client/timeline"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { TimelineFoldRow, TimelineLineRow } from "./TimelineEvents.tsx"

const board = {
  seq: 1,
  actors: { claude: { id: "claude", kind: "agent", name: "Claude Code · T3 Code", client: "Claude Code · T3 Code", color: "#c96", createdAt: 1 } },
  statuses: {},
} as unknown as BoardState

const moved = (id: string, ts: number, to = "Done"): TimelineLine => ({ kind: "status", id, ts, from: "Todo", to, actorId: "claude" })
const render = (line: TimelineLine) => renderToStaticMarkup(createElement(TimelineLineRow, { board, line }))

describe("a thread's lines", () => {
  it("a status move: its words, and the source that moved it in the hover", () => {
    const html = render(moved("status:1", Date.now()))
    expect(html).toContain('data-timeline-line="status"')
    expect(html).toContain("Todo → Done")
    expect(html).toContain('title="Claude Code · T3 Code"')
  })

  it("marks a move caused by a deleted column with a muted note (CEL-234)", () => {
    const html = render({ kind: "status", id: "status:2", ts: Date.now(), from: "Review", to: "In Progress", actorId: "claude", fromDeleted: true })
    expect(html).toContain("Review → In Progress")
    expect(html).toContain("Review was deleted")
  })

  it("a fold shows how many it hides and its newest line", () => {
    const lines = [moved("a", 1, "In Progress"), moved("b", 2, "Todo"), moved("c", 3, "Done")]
    const fold: TimelineFold = { kind: "fold", id: "fold:a", lines, newest: lines[2]! }
    const html = renderToStaticMarkup(createElement(TimelineFoldRow, { board, fold }))
    expect(html).toContain("2 earlier · show")
    expect(html).toContain('data-timeline-id="c"')
    expect(html).not.toContain('data-timeline-id="a"')
  })
})
