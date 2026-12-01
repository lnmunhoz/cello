import type { ApprovalRequested } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import {
  APPROVAL_MODES,
  cardOutcomeLabel,
  cardProjectKey,
  formatApproveLabel,
  OUTCOME_LABEL,
  singleLineText,
} from "./approval.ts"

const makeCard = (overrides: Partial<ApprovalRequested> = {}): ApprovalRequested => ({
  kind: "approvalRequested",
  requestId: "r1",
  toolUseId: "tu1",
  title: "Move 3 tasks to Backlog",
  verb: "Move",
  rows: [
    { index: 0, key: "THAI-41", title: "Autocomplete flickers", changes: [{ field: "column", from: "Todo", to: "Backlog" }] },
    { index: 1, key: "THAI-44", title: "Dark mode", changes: [{ field: "column", from: "Todo", to: "Backlog" }] },
    { index: 2, key: "THAI-45", title: "Bulk import", changes: [{ field: "column", from: "In Progress", to: "Backlog" }] },
  ],
  ...overrides,
})

describe("formatApproveLabel", () => {
  it("combines the card verb with the checked count for multi-task cards", () => {
    const card = makeCard()
    expect(formatApproveLabel(card, [0, 1, 2])).toBe("Move 3 tasks")
    expect(formatApproveLabel(card, [0, 2])).toBe("Move 2 tasks")
    expect(formatApproveLabel(card, [])).toBe("Move 0 tasks")
  })

  it("names the task key when one keyed task is checked", () => {
    const card = makeCard()
    expect(formatApproveLabel(card, [1])).toBe("Move THAI-44")

    const commentCard = makeCard({
      title: "Comment on CEL-3",
      verb: "Comment on",
      rows: [{ index: 0, key: "CEL-3", title: "Sidebar", changes: [{ field: "comment", from: null, to: "Looks good" }] }],
    })
    expect(formatApproveLabel(commentCard, [0])).toBe("Comment on CEL-3")
    expect(formatApproveLabel(commentCard, [])).toBe("Comment on CEL-3")
  })

  it("uses task counts when rows have null keys (new tasks)", () => {
    const createCard = makeCard({
      title: "Create 2 tasks in CEL",
      verb: "Create",
      rows: [
        { index: 0, key: null, title: "Dark mode", changes: [{ field: "column", from: null, to: "Backlog" }] },
        { index: 1, key: null, title: "Export", changes: [{ field: "column", from: null, to: "Todo" }] },
      ],
    })
    expect(formatApproveLabel(createCard, [0, 1])).toBe("Create 2 tasks")
    expect(formatApproveLabel(createCard, [0])).toBe("Create 1 task")
    expect(formatApproveLabel(createCard, [])).toBe("Create 0 tasks")
  })
})

describe("cardProjectKey", () => {
  it("returns the shared project key from row keys or create title, else null", () => {
    expect(cardProjectKey(makeCard())).toBe("THAI")
    expect(
      cardProjectKey(
        makeCard({
          rows: [
            { index: 0, key: "THAI-1", title: "A", changes: [] },
            { index: 1, key: "CEL-2", title: "B", changes: [] },
          ],
        }),
      ),
    ).toBeNull()
    expect(
      cardProjectKey(
        makeCard({
          title: "Create 2 tasks in CEL",
          verb: "Create",
          rows: [{ index: 0, key: null, title: "A", changes: [] }],
        }),
      ),
    ).toBe("CEL")
  })
})

describe("OUTCOME_LABEL", () => {
  it("maps every card outcome to its display label", () => {
    expect(OUTCOME_LABEL).toEqual({
      approved: "Approved",
      cancelled: "Cancelled",
      closed: "Closed",
    })
  })
})

describe("singleLineText", () => {
  it("collapses embedded newlines, carriage returns and tabs into single spaces", () => {
    expect(singleLineText("Real title\nTHAI-99 Fake row")).toBe("Real title THAI-99 Fake row")
    expect(singleLineText("Line one\r\n\tLine two\n\nLine three")).toBe("Line one Line two Line three")
    expect(singleLineText("  Spaced   title  ")).toBe("Spaced title")
  })
})


describe("approval mode", () => {
  it("names an auto card's outcome apart from one you approved", () => {
    expect(cardOutcomeLabel("approved", true)).toBe("Applied automatically")
    expect(cardOutcomeLabel("approved", false)).toBe("Approved")
    expect(cardOutcomeLabel("cancelled", false)).toBe("Cancelled")
  })

  it("says what each mode does, and which one the switch goes to", () => {
    expect(APPROVAL_MODES.ask).toMatchObject({ label: "Ask", hint: "Ask: approve each change", next: "auto" })
    expect(APPROVAL_MODES.auto).toMatchObject({
      label: "Auto",
      hint: "Auto: changes apply without asking; archive still asks",
      next: "ask",
    })
  })
})
