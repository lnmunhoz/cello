// Pure rules for custom columns on the board (CEL-234): next colour, placements for create and
// move left/right, default delete target, and delete dialog counts.
import { placement } from "@cello/client/sync/selectors"
import { STATUS_KIND_NAMES, type Status, type StatusCategory } from "@cello/contract/entities"
import { positionBetween } from "@cello/domain/position"
import { isClosedCategory } from "@cello/domain/status"
import { plural } from "@cello/domain/words"
import { PALETTE } from "@cello/ui"

/** A column still waiting for the server's confirmation: no drops, no inline create, no menu. */
export const isOptimisticStatus = (id: string): boolean => id.startsWith("optimistic:")

/** Human label for a column's kind (for tooltips and screen readers). */
export const kindName = (category: StatusCategory): string => (category === "other" ? "Other" : STATUS_KIND_NAMES[category])

/** Next PALETTE colour no live column uses yet; wraps to the first when all 10 are taken (D5). */
export const nextColumnColor = (liveStatuses: ReadonlyArray<{ readonly color: string }>): string => {
  const used = new Set(liveStatuses.map((s) => s.color.toLowerCase()))
  return PALETTE.find((color) => !used.has(color.toLowerCase())) ?? PALETTE[0]
}

export interface ColumnPlacement {
  readonly before: string | null
  readonly after: string | null
  readonly position: string
}

/**
 * Where a new column lands: right after the last visible column, before any trailing hidden ones (D1).
 * The server gets only the confirmed column below it (none: the end), never `before`: it places the new
 * one right above that, past any column created meanwhile, so quick submits keep their order. Optimistic
 * ids are never sent, while the local `position` still sorts after any optimistic column already shown.
 */
export const newColumnPlacement = (liveStatuses: ReadonlyArray<Status>): ColumnPlacement => {
  const confirmed = liveStatuses.filter((s) => !isOptimisticStatus(s.id))
  const lastConfirmedVisible = confirmed.findLastIndex((s) => !s.hidden)
  const after = lastConfirmedVisible === -1 ? null : (confirmed[lastConfirmedVisible + 1]?.id ?? null)

  const lastVisible = liveStatuses.findLastIndex((s) => !s.hidden)
  const localIndex = lastVisible === -1 ? liveStatuses.length : lastVisible + 1
  const prev = localIndex > 0 ? liveStatuses[localIndex - 1] : undefined
  const next = liveStatuses[localIndex]
  const position = positionBetween(prev?.position ?? null, next?.position ?? null)

  return { before: null, after, position }
}

export interface ColumnMove {
  readonly placement: ColumnPlacement
  /** 1-based position among visible columns after the move. */
  readonly position: number
  readonly total: number
  readonly announcement: string
}

/**
 * Moves a column one step left or right among the columns on the board, leaving folded hidden columns
 * in place (D3). `unfolded`: the hidden columns shown open, which take part like the visible ones, so an
 * unfolded Backlog can go anywhere. Returns null at the ends, and for folded or optimistic columns.
 */
export const moveColumnPlacement = (
  liveStatuses: ReadonlyArray<Status>,
  statusId: string,
  direction: "left" | "right",
  unfolded: ReadonlyArray<string> = [],
): ColumnMove | null => {
  if (isOptimisticStatus(statusId)) return null
  const confirmed = liveStatuses.filter((s) => !isOptimisticStatus(s.id))
  const visible = confirmed.filter((s) => !s.hidden || unfolded.includes(s.id))
  const index = visible.findIndex((s) => s.id === statusId)
  if (index === -1) return null
  const targetVisibleIndex = direction === "left" ? index - 1 : index + 1
  const neighbor = visible[targetVisibleIndex]
  if (!neighbor) return null

  const self = visible[index]!
  const others = confirmed.filter((s) => s.id !== statusId)
  const neighborIndex = others.findIndex((s) => s.id === neighbor.id)
  const insertAt = direction === "left" ? neighborIndex : neighborIndex + 1
  const position = targetVisibleIndex + 1
  const total = visible.length
  return {
    placement: placement(others, insertAt),
    position,
    total,
    announcement: `${self.name} moved to position ${position} of ${total}`,
  }
}

/**
 * Default target when deleting a column that holds tasks: the nearest column to its left in board order
 * (hidden included), or to its right if none, that isn't Done or Canceled, so its tasks don't quietly
 * finish (D4). With only those left, the plain neighbour: left, or right if it is first.
 */
export const defaultDeleteTarget = (liveStatuses: ReadonlyArray<Status>, statusId: string): Status | undefined => {
  const confirmed = liveStatuses.filter((s) => !isOptimisticStatus(s.id))
  const index = confirmed.findIndex((s) => s.id === statusId)
  if (index === -1) return undefined
  const open = (s: Status) => !isClosedCategory(s.category)
  return confirmed.slice(0, index).findLast(open) ?? confirmed.slice(index + 1).find(open) ??
    (index > 0 ? confirmed[index - 1] : confirmed[1])
}

/**
 * Summary line for the delete dialog when a column holds tasks across one or more projects (D4b).
 * Returns null when the column is empty.
 */
export const deleteTaskSummary = (
  counts: ReadonlyArray<{ readonly project: { readonly name: string }; readonly count: number }>,
): { readonly total: number; readonly summary: string } | null => {
  const nonEmpty = counts.filter((c) => c.count > 0)
  const total = nonEmpty.reduce((sum, c) => sum + c.count, 0)
  if (total === 0) return null
  const tasks = plural(total, "task")
  if (nonEmpty.length === 1) {
    return { total, summary: `${tasks} in ${nonEmpty[0]!.project.name}` }
  }
  const breakdown = nonEmpty.map((c) => `${c.project.name} ${c.count}`).join(" · ")
  return { total, summary: `${tasks} across ${nonEmpty.length} projects: ${breakdown}` }
}
