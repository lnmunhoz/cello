// Pure formatting helpers for Cello chat approval cards and write rows (CEL-153).
import type { ApprovalRequested, ChatItem } from "@cello/domain/chat"
import { parseTaskKey, PROJECT_KEY } from "@cello/domain/taskKey"
import { plural } from "@cello/domain/words"

export type CardOutcome = Extract<ChatItem, { kind: "card" }>["outcome"]

/** Domain card change extended with optional full body and extracted URLs (pending backend schema). */
export type ApprovalChange = ApprovalRequested["rows"][number]["changes"][number] & {
  readonly body?: string | null
  readonly links?: ReadonlyArray<string> | null
}

export const OUTCOME_LABEL: Readonly<Record<CardOutcome, string>> = {
  approved: "Approved",
  cancelled: "Cancelled",
  closed: "Closed",
}

/**
 * Primary Approve button label: the card's verb plus what stays checked, e.g.
 * "Move 3 tasks", "Move THAI-44", "Comment on CEL-3", "Create 2 tasks", "Move 0 tasks".
 */
export const formatApproveLabel = (card: ApprovalRequested, checkedIndexes: ReadonlyArray<number>): string => {
  const checked = card.rows.filter((row) => checkedIndexes.includes(row.index))
  if (checked.length === 1 && checked[0]!.key !== null) return `${card.verb} ${checked[0]!.key}`
  if (checked.length === 0 && card.rows.length === 1 && card.rows[0]!.key !== null) {
    return `${card.verb} ${card.rows[0]!.key}`
  }
  return `${card.verb} ${plural(checked.length, "task")}`
}

/** First non-empty line of a comment or description preview, trimmed. */
export const firstLineOf = (text: string): string => {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed !== "") return trimmed
  }
  return ""
}

/** Collapses embedded newlines, tabs and runs of spaces so a row title stays plain text on one line. */
export const singleLineText = (text: string): string =>
  text.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim()

/** Splits an http(s) URL into its emphasised host and the remaining path/query/hash; keeps other schemes intact. */
export const formatLinkParts = (raw: string): { readonly host: string; readonly rest: string } => {
  try {
    const url = new URL(raw)
    if ((url.protocol === "http:" || url.protocol === "https:") && url.host) {
      const rest = `${url.pathname === "/" && !url.search && !url.hash ? "" : url.pathname}${url.search}${url.hash}`
      return { host: url.host, rest }
    }
  } catch {
    // Non-URL text falls through verbatim.
  }
  return { host: raw, rest: "" }
}

/**
 * Splits `text` around the first case-insensitive occurrence of a valid task key so the UI
 * can render that key as a live `TaskLink`. Returns null when `key` isn't a task key or isn't in `text`.
 */
export const splitTaskKey = (
  text: string,
  key: string,
): { readonly before: string; readonly key: string; readonly after: string } | null => {
  const parsed = parseTaskKey(key)
  if (!parsed) return null
  const normalized = `${parsed.projectKey}-${parsed.number}`
  const idx = text.toUpperCase().indexOf(normalized)
  if (idx === -1) return null
  return {
    before: text.slice(0, idx),
    key: normalized,
    after: text.slice(idx + normalized.length),
  }
}

const CREATE_TITLE_PROJECT = new RegExp(`\\bin (${PROJECT_KEY.source.slice(1, -1)})$`)

/** The single project key a card targets (from its row keys, or a create card's title), or null when mixed/unknown. */
export const cardProjectKey = (card: ApprovalRequested): string | null => {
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
