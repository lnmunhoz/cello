// Pure formatting helpers for Cello chat approval cards and write rows (CEL-153).
import { type ApprovalMode, type BoardApproval, CARD_EDGE, type ChatItem, type ExternalApproval, MAX_CARD_INPUT } from "@cello/domain/chat"
import { parseTaskKey, PROJECT_KEY_PATTERN } from "@cello/domain/taskKey"
import { plural } from "@cello/domain/words"

export type CardOutcome = Extract<ChatItem, { kind: "card" }>["outcome"]

export const OUTCOME_LABEL: Readonly<Record<CardOutcome, string>> = {
  approved: "Approved",
  cancelled: "Cancelled",
  closed: "Closed",
}

/** A decided card's outcome, as its line says it: one the auto mode applied says so. */
export const cardOutcomeLabel = (outcome: CardOutcome, auto: boolean): string =>
  auto && outcome === "approved" ? "Applied automatically" : OUTCOME_LABEL[outcome]

/** The composer's approval mode switch (Shift+Tab): its label, what the mode does, and the mode it switches to. */
export const APPROVAL_MODES: Readonly<
  Record<ApprovalMode, { readonly label: string; readonly hint: string; readonly next: ApprovalMode }>
> = {
  ask: { label: "Ask", hint: "Ask: approve each change", next: "auto" },
  auto: { label: "Auto", hint: "Auto: changes apply without asking; archiving or deleting still asks", next: "ask" },
}

/**
 * Primary Approve button label: the card's verb plus what stays checked, e.g.
 * "Move 3 tasks", "Move THAI-44", "Comment on CEL-3", "Create 2 tasks", "Move 0 tasks".
 */
export const formatApproveLabel = (card: BoardApproval, checkedIndexes: ReadonlyArray<number>): string => {
  const checked = card.rows.filter((row) => checkedIndexes.includes(row.index))
  if (checked.length === 1 && checked[0]!.key !== null) return `${card.verb} ${checked[0]!.key}`
  if (checked.length === 0 && card.rows.length === 1 && card.rows[0]!.key !== null) {
    return `${card.verb} ${card.rows[0]!.key}`
  }
  return `${card.verb} ${plural(checked.length, "task")}`
}

/** Collapses embedded newlines, tabs and runs of spaces so a row title stays plain text on one line. */
export const singleLineText = (text: string): string =>
  text.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/ {2,}/g, " ").trim()

const CREATE_TITLE_PROJECT = new RegExp(`\\bin (${PROJECT_KEY_PATTERN})$`)

/** The single project key a card targets (from its row keys, or a create card's title), or null when mixed/unknown. */
export const cardProjectKey = (card: BoardApproval): string | null => {
  const keys = new Set<string>()
  for (const row of card.rows) {
    if (row.key === null) continue
    const parsed = parseTaskKey(row.key)
    if (parsed) keys.add(parsed.projectKey)
  }
  if (keys.size === 1) return [...keys][0]!
  if (keys.size > 1) return null
  const match = CREATE_TITLE_PROJECT.exec(card.title)
  return match ? match[1]!.toUpperCase() : null
}

/** An input as the card shows it: its start, how many characters are left out, and its end. */
export interface InputView {
  readonly start: string
  readonly hidden: number
  readonly end: string
}

/**
 * What an MCP call's card shows of its input (CEL-241): all of it up to MAX_CARD_INPUT; past that, its start and its
 * end around a gap of `hidden` characters until opened; opened, all the card was sent, with the gap it never had.
 */
export const externalInputView = (
  card: Pick<ExternalApproval, "input" | "tail" | "length">,
  open: boolean,
): InputView => {
  if (card.length <= MAX_CARD_INPUT || (open && card.tail === null)) return { start: card.input, hidden: 0, end: "" }
  // oxlint-disable-next-line typescript/no-misused-spread -- code points on purpose: an edge never splits a surrogate pair
  const head = [...card.input]
  // oxlint-disable-next-line typescript/no-misused-spread -- as above
  const tail = card.tail === null ? head : [...card.tail]
  if (open) return { start: card.input, hidden: card.length - head.length - tail.length, end: card.tail ?? "" }
  return { start: head.slice(0, CARD_EDGE).join(""), hidden: card.length - 2 * CARD_EDGE, end: tail.slice(-CARD_EDGE).join("") }
}
