import type { BoardApproval } from "@cello/domain/chat"
import { CHAT_FEATURES, MCP_FEATURE, TOOLS_FEATURE } from "@cello/domain/chatFeatures"
import { describe, expect, it } from "vitest"
import {
  APPROVAL_MODES,
  cardOutcomeLabel,
  cardProjectKey,
  externalInputView,
  formatApproveLabel,
  offeredModes,
  OUTCOME_LABEL,
  singleLineText,
} from "./approval.ts"

const makeCard = (overrides: Partial<BoardApproval> = {}): BoardApproval => ({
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

  it("says what each mode does, and which one Shift+Tab goes to: never full", () => {
    expect(APPROVAL_MODES.ask).toMatchObject({ label: "Ask", hint: "Approve each change", next: "auto" })
    expect(APPROVAL_MODES.auto).toMatchObject({
      label: "Auto",
      hint: "Board changes apply without asking; archive, delete and calls to other servers still ask",
      next: "ask",
    })
    expect(APPROVAL_MODES.full).toMatchObject({ label: "Full access", hint: "Everything runs without asking, archive, delete and calls to other servers too", next: "ask" })
  })

  it("offers Full access only when the app says it knows it (CEL-257)", () => {
    expect(offeredModes(CHAT_FEATURES)).toEqual(["ask", "auto", "full"])
    expect(offeredModes([MCP_FEATURE, TOOLS_FEATURE])).toEqual(["ask", "auto"])
    expect(offeredModes(undefined)).toEqual(["ask", "auto"])
  })
})

describe("externalInputView: what an MCP call's card shows of its input (CEL-241)", () => {
  const text = (n: number, c = "a") => c.repeat(n)

  it("up to MAX_CARD_INPUT, all of it", () => {
    expect(externalInputView({ input: text(4_000), tail: null, length: 4_000 }, false)).toEqual({ start: text(4_000), hidden: 0, end: "" })
  })

  it("longer, its start and its end around a gap, until opened", () => {
    const input = `${text(2_000)}${text(1_000, "b")}${text(2_000, "c")}`
    expect(externalInputView({ input, tail: null, length: 5_000 }, false)).toEqual({ start: text(2_000), hidden: 1_000, end: text(2_000, "c") })
    expect(externalInputView({ input, tail: null, length: 5_000 }, true)).toEqual({ start: input, hidden: 0, end: "" })
  })

  it("past what a card is sent, the gap stays even opened: the card never had that part", () => {
    const card = { input: text(62_000), tail: text(2_000, "z"), length: 90_000 }
    expect(externalInputView(card, false)).toEqual({ start: text(2_000), hidden: 86_000, end: text(2_000, "z") })
    expect(externalInputView(card, true)).toEqual({ start: text(62_000), hidden: 26_000, end: text(2_000, "z") })
  })
})
