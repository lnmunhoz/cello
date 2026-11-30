// What a status's category says about its tasks; one place, so every service reads it the same way.

/** The categories of finished statuses (Done, Canceled). */
const CLOSED_CATEGORIES: ReadonlySet<string> = new Set(["completed", "canceled"])

/** Whether a status of this category is closed: its tasks are finished. */
export const isClosedCategory = (category: string): boolean => CLOSED_CATEGORIES.has(category)

/**
 * The categories `cello task list` shows by default: tasks to do or in progress. Backlog
 * shows with --status Backlog. `other` (a category this build doesn't know, CEL-178; the database never
 * stores it) is active: its tasks are work in flight, and hiding them from the default list would lose them.
 */
const ACTIVE_CATEGORIES: ReadonlySet<string> = new Set(["unstarted", "started", "other"])

/** Whether a status of this category holds tasks that are active: not Backlog, not finished. */
export const isActiveCategory = (category: string): boolean => ACTIVE_CATEGORIES.has(category)

// Custom columns (CEL-234): the rules every entry point shares. Structural types, since domain can't import the contract.

/** What the column rules read of a status. */
export interface ColumnLike {
  readonly id: string
  readonly name: string
  readonly category: string
  readonly hidden: boolean
  readonly deletedAt: number | null
}

/** Why a change to a column is refused: the field it names and a sentence for the human. */
export interface Refusal {
  readonly field: string
  readonly reason: string
}

/** A column nobody deleted. Deleted ones stay so history can name them. */
export const isLiveStatus = (status: { readonly deletedAt: number | null }): boolean => status.deletedAt === null

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/**
 * Where a task goes when nobody names a column, from statuses in board order: the first live Backlog column,
 * even a hidden one (a new task is an idea until someone moves it, Lucas, CEL-234); else the first visible
 * live Not started column; else the first visible live column; else the first live one.
 */
export const defaultStatus = <S extends ColumnLike>(statuses: ReadonlyArray<S>): S | undefined => {
  const live = statuses.filter(isLiveStatus)
  return live.find((s) => s.category === "backlog") ??
    live.find((s) => s.category === "unstarted" && !s.hidden) ??
    live.find((s) => !s.hidden) ??
    live[0]
}

/**
 * Why `id` can't be deleted, moving its `taskCount` tasks to `moveTo` (null: none named), or null when it can.
 * The last live column and the last live Done column stay; tasks never move without a named live target.
 */
export const deleteRefusal = (statuses: ReadonlyArray<ColumnLike>, id: string, moveTo: string | null, taskCount: number): Refusal | null => {
  const live = statuses.filter(isLiveStatus)
  const self = live.find((s) => s.id === id)
  if (!self) return { field: "id", reason: "that column is already deleted" }
  if (live.length === 1) return { field: "id", reason: `${self.name} is the last column: a board needs one` }
  if (self.category === "completed" && live.filter((s) => s.category === "completed").length === 1) {
    return { field: "id", reason: `${self.name} is the last Done column: make another column Done first` }
  }
  if (moveTo === null) {
    return taskCount === 0
      ? null
      : { field: "moveTo", reason: `${self.name} has ${plural(taskCount, "task")}: name a column to move them to` }
  }
  if (moveTo === id) return { field: "moveTo", reason: `move ${self.name}'s tasks to another column, not ${self.name} itself` }
  if (!live.some((s) => s.id === moveTo)) {
    return { field: "moveTo", reason: `move the tasks to a column on this board: ${live.filter((s) => s.id !== id).map((s) => s.name).join(", ")}` }
  }
  return null
}

/** Why `id` can't change to `category`, or null: the last live Done column stays Done. */
export const kindChangeRefusal = (statuses: ReadonlyArray<ColumnLike>, id: string, category: string): Refusal | null => {
  const live = statuses.filter(isLiveStatus)
  const self = live.find((s) => s.id === id)
  if (!self || self.category !== "completed" || category === "completed") return null
  return live.some((s) => s.id !== id && s.category === "completed")
    ? null
    : { field: "category", reason: `${self.name} is the last Done column: make another column Done first` }
}

/** Why `id` can't be hidden, or null: the board keeps one visible live column. */
export const hideRefusal = (statuses: ReadonlyArray<ColumnLike>, id: string, hidden: boolean): Refusal | null => {
  if (!hidden) return null
  const self = statuses.find((s) => s.id === id)
  const othersVisible = statuses.some((s) => s.id !== id && isLiveStatus(s) && !s.hidden)
  return othersVisible || !self ? null : { field: "hidden", reason: `${self.name} is the last visible column: show another one first` }
}
