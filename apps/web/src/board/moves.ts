// Which card a drop moved, from the board's lists before and after it, and what that changes.
import type { Ordering } from "@cello/client/sync/ordering"
import { placement, placementAtEnd } from "@cello/client/sync/selectors"
import * as Predicate from "effect/Predicate"

export type Lists = Readonly<Record<string, ReadonlyArray<string>>>

export interface Move {
  readonly key: string
  readonly to: string
  readonly index: number
}

const locate = (lists: Lists, key: string) => {
  for (const [list, keys] of Object.entries(lists)) {
    const index = keys.indexOf(key)
    if (index !== -1) return { list, index }
  }
  return null
}

/** The key a drop's details name, when they name one (the kanban's details aren't typed with it). */
export const movedKeyOf = (details: unknown): string | undefined =>
  Predicate.hasProperty(details, "key") && typeof details.key === "string" ? details.key : undefined

/** The moved card and where it landed. `hint` is the key the drag reported, when it did. */
export const findMove = (prev: Lists, next: Lists, hint?: string): Move | null => {
  if (hint) {
    const at = locate(next, hint)
    const was = locate(prev, hint)
    if (at && (!was || was.list !== at.list || was.index !== at.index)) return { key: hint, to: at.list, index: at.index }
  }
  // A card that changed column.
  for (const [list, keys] of Object.entries(next)) {
    for (const [index, key] of keys.entries()) {
      if (locate(prev, key)?.list !== list) return { key, to: list, index }
    }
  }
  // Within one column: the card whose neighbors changed most, i.e. the one that jumped.
  for (const [list, keys] of Object.entries(next)) {
    const before = prev[list] ?? []
    if (keys.every((k, i) => before[i] === k)) continue
    const first = keys.findIndex((k, i) => before[i] !== k)
    const last = keys.length - 1 - [...keys].reverse().findIndex((k, i) => before[before.length - 1 - i] !== k)
    // Moved down: the old first differing card now sits at `last`. Moved up: the old last one sits at `first`.
    if (before[first] === keys[last]) return { key: keys[last]!, to: list, index: last }
    return { key: keys[first]!, to: list, index: first }
  }
  return null
}

/**
 * Where a drop lands among `among` (a column's own cards in position order, without the moved one),
 * when the column shows only some of them (a filter, CEL-52) or shows others too (folded Needs input
 * cards): right after the nearest shown card above it that's among them, else right before the nearest
 * one below it, else at the end. With every card shown, that's the drop's own index.
 */
export const indexAmong = (shown: ReadonlyArray<string>, move: Move, among: ReadonlyArray<{ readonly id: string }>): number => {
  const at = (id: string | undefined) => (id === undefined || id === move.key ? -1 : among.findIndex((t) => t.id === id))
  for (let i = move.index - 1; i >= 0; i--) {
    const found = at(shown[i])
    if (found !== -1) return found + 1
  }
  for (let i = move.index + 1; i < shown.length; i++) {
    const found = at(shown[i])
    if (found !== -1) return found
  }
  return among.length
}

export interface Drop {
  readonly statusId: string
  readonly before: string | null
  readonly after: string | null
  readonly position: string
}

/**
 * What a drop changes. `target` is the column it landed in, in position order and without the card.
 * In manual order the card goes between its new neighbors. In any other order the ordering places
 * it, so only a change of column counts: it changes the status and the card goes to the end of the
 * column's manual order. A drop within its own column is null, nothing to send.
 */
export const dropOf = (
  move: Move,
  fromStatusId: string,
  ordering: Ordering,
  target: ReadonlyArray<{ readonly id: string; readonly position: string }>,
): Drop | null => {
  if (ordering === "manual") return { statusId: move.to, ...placement(target, move.index) }
  if (move.to === fromStatusId) return null
  return { statusId: move.to, ...placementAtEnd(target) }
}
