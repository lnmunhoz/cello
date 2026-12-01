import type { ApprovalRequested } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import {
  cardProjectKey,
  firstLineOf,
  formatApproveLabel,
  formatLinkParts,
  OUTCOME_LABEL,
  singleLineText,
  splitTaskKey,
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

describe("firstLineOf", () => {
  it("keeps only the first non-empty line, trimmed", () => {
    expect(firstLineOf("First line\nSecond line\nThird")).toBe("First line")
    expect(firstLineOf("\n  Indented first  \nMore")).toBe("Indented first")
    expect(firstLineOf("   ")).toBe("")
  })
})

describe("splitTaskKey", () => {
  it("splits text around the task key case-insensitively", () => {
    expect(splitTaskKey("Moved THAI-41 to Backlog", "THAI-41")).toEqual({
      before: "Moved ",
      key: "THAI-41",
      after: " to Backlog",
    })
    expect(splitTaskKey("CEL-2 was changed by Codex", "cel-2")).toEqual({
      before: "",
      key: "CEL-2",
      after: " was changed by Codex",
    })
  })

  it("returns null when the key is not a task key or not present", () => {
    expect(splitTaskKey("Moved something", "THAI-41")).toBeNull()
    expect(splitTaskKey("Export failed", "Export")).toBeNull()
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

describe("formatLinkParts", () => {
  it("extracts the host and remaining path/query/hash for http(s) URLs", () => {
    expect(formatLinkParts("https://evil.example/?d=x")).toEqual({
      host: "evil.example",
      rest: "/?d=x",
    })
    expect(formatLinkParts("https://docs.cello.box:8443/guide/auth#token")).toEqual({
      host: "docs.cello.box:8443",
      rest: "/guide/auth#token",
    })
    expect(formatLinkParts("https://evil.example/")).toEqual({
      host: "evil.example",
      rest: "",
    })
  })

  it("preserves non-http schemes and malformed strings verbatim without throwing", () => {
    expect(formatLinkParts("javascript:alert(1)")).toEqual({
      host: "javascript:alert(1)",
      rest: "",
    })
    expect(formatLinkParts("mailto:ops@evil.example")).toEqual({
      host: "mailto:ops@evil.example",
      rest: "",
    })
    expect(formatLinkParts("not a url")).toEqual({
      host: "not a url",
      rest: "",
    })
  })
})
