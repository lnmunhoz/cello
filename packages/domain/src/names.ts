// Statuses, labels, milestones, workspaces and priorities by the name a person or an agent typed (CEL-153):
// one matcher for the CLI, the server and chat. A miss is a NameProblem; each caller words its own message.
import { closeMatches, orList } from "./words.ts"

export type NameKind = "status" | "label" | "milestone" | "priority" | "project" | "workspace"

/** A name that matched nothing: what was asked for, the names there are and the close ones. */
export interface NameProblem {
  readonly kind: NameKind
  readonly name: string
  readonly names: ReadonlyArray<string>
  readonly close: ReadonlyArray<string>
}

/**
 * The first part of every "no such name" message: `No label named "deck" in CEL (did you mean decks or deco?)`.
 * No period and no list of names: each caller ends it its own way. `word` replaces the kind ("column" for a
 * status), `lead` the "No <word>" (`task label` says "none named" for the second unknown label).
 */
export const nameProblemText = (
  problem: NameProblem,
  options: { readonly projectKey?: string; readonly word?: string; readonly lead?: string } = {},
): string => {
  const where = options.projectKey === undefined ? "" : ` in ${options.projectKey}`
  const close = problem.close.length ? ` (did you mean ${orList(problem.close)}?)` : ""
  return `${options.lead ?? `No ${options.word ?? problem.kind}`} named "${problem.name.trim()}"${where}${close}`
}

/** A row's name by its id (a status, label, milestone or actor), else `missing`. */
export function nameOf(rows: ReadonlyArray<{ readonly id: string; readonly name: string }>, id: string | null | undefined): string
export function nameOf<M extends string | null>(
  rows: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  id: string | null | undefined,
  missing: M,
): string | M
export function nameOf(rows: ReadonlyArray<{ readonly id: string; readonly name: string }>, id: string | null | undefined, missing: string | null = "?") {
  return rows.find((row) => row.id === id)?.name ?? missing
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
const PRIORITY_LEVELS = [0, 1, 2, 3, 4] as const satisfies ReadonlyArray<PriorityLevel>
const PRIORITIES: ReadonlyMap<string, PriorityLevel> = new Map(
  PRIORITY_LEVELS.flatMap((level): Array<[string, PriorityLevel]> => [[PRIORITY_LABELS[level].toLowerCase(), level], [String(level), level]]),
)

/** A priority by name (any case) or number 0-4. */
export const priorityOf = (value: string): { readonly found: PriorityLevel } | { readonly problem: NameProblem } => {
  const wanted = value.trim().toLowerCase()
  const found = PRIORITIES.get(wanted)
  return found !== undefined
    ? { found }
    : { problem: { kind: "priority", name: value, names: PRIORITY_NAMES, close: closeMatches(wanted, PRIORITY_NAMES) } }
}
