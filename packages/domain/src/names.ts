// Statuses, labels, milestones, workspaces and priorities by the name a person or an agent typed (CEL-153):
// one matcher for the CLI, the server and chat. A miss is a NameProblem; each caller words its own message.
import { closeMatches } from "./words.ts"

export type NameKind = "status" | "label" | "milestone" | "priority" | "project" | "workspace"

/** A name that matched nothing: what was asked for, the names there are and the close ones. */
export interface NameProblem {
  readonly kind: NameKind
  readonly name: string
  readonly names: ReadonlyArray<string>
  readonly close: ReadonlyArray<string>
}

/** Two names are the same in any case, spaces at either end ignored. */
export const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The row called `name`, or the problem: the names there are and the close matches. */
export const findNamed = <T extends { readonly name: string }>(
  kind: NameKind,
  rows: ReadonlyArray<T>,
  name: string,
): { readonly found: T } | { readonly problem: NameProblem } => {
  const found = rows.find((row) => sameName(row.name, name))
  if (found) return { found }
  const names = rows.map((row) => row.name.trim())
  return { problem: { kind, name, names, close: closeMatches(name.trim(), names) } }
}

export type PriorityLevel = 0 | 1 | 2 | 3 | 4

/** How each priority reads, by its level: `PRIORITY_LABELS[task.priority]`. */
export const PRIORITY_LABELS = ["None", "Urgent", "High", "Medium", "Low"] as const

// Most urgent first, none last: the order a problem lists them in.
const PRIORITY_NAMES = [...PRIORITY_LABELS.slice(1), PRIORITY_LABELS[0]].map((label) => label.toLowerCase())
const PRIORITIES = Object.fromEntries(
  PRIORITY_LABELS.flatMap((label, level) => [[label.toLowerCase(), level], [String(level), level]]),
) as Record<string, PriorityLevel>

/** A priority by name (any case) or number 0-4. */
export const priorityOf = (value: string): { readonly found: PriorityLevel } | { readonly problem: NameProblem } => {
  const wanted = value.trim().toLowerCase()
  return Object.hasOwn(PRIORITIES, wanted)
    ? { found: PRIORITIES[wanted]! }
    : { problem: { kind: "priority", name: value, names: PRIORITY_NAMES, close: closeMatches(wanted, PRIORITY_NAMES) } }
}
