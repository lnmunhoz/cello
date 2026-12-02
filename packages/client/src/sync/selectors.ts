// Read-only views over client state, shared by every screen.
import type { Project, Status, Task } from "@cello/contract/entities"
import { positionBetween } from "@cello/domain/position"
import { liveStatuses } from "@cello/domain/status"
import type { BoardState } from "./applyEvents.ts"

export const comparePosition = (a: { readonly position: string }, b: { readonly position: string }): number =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0

export const byPosition = <T extends { readonly position: string }>(rows: Iterable<T>): T[] => [...rows].sort(comparePosition)

/** The workspace's live columns in board order. A deleted column (CEL-234) stays in state only so history can name it. */
export const statusesOf = (state: BoardState, workspaceId: string): Status[] =>
  byPosition(liveStatuses(Object.values(state.statuses).filter((s) => s.workspaceId === workspaceId)))

/** How many tasks a column holds in each project (CEL-234), archived ones too since a delete moves them; projects by name. */
export const columnTaskCounts = (state: BoardState, statusId: string): Array<{ project: Project; count: number; archived: number }> => {
  const counts = new Map<string, { count: number; archived: number }>()
  for (const t of Object.values(state.tasks)) {
    if (t.statusId !== statusId) continue
    const c = counts.get(t.projectId) ?? { count: 0, archived: 0 }
    counts.set(t.projectId, { count: c.count + 1, archived: c.archived + (t.archivedAt === null ? 0 : 1) })
  }
  return [...counts].flatMap(([id, c]) => (state.projects[id] ? [{ project: state.projects[id], ...c }] : []))
    .sort((a, b) => a.project.name.localeCompare(b.project.name))
}

export interface BoardColumns {
  readonly visible: ReadonlyArray<Status>
  readonly hidden: ReadonlyArray<Status>
  /** Every status id → its open tasks in this project, in position order. */
  readonly tasks: Readonly<Record<string, ReadonlyArray<Task>>>
}

export const boardColumns = (state: BoardState, workspaceId: string, projectId: string): BoardColumns => {
  const statuses = statusesOf(state, workspaceId)
  const tasks: Record<string, Task[]> = Object.fromEntries(statuses.map((s) => [s.id, []]))
  for (const t of Object.values(state.tasks)) {
    if (t.projectId === projectId && t.archivedAt === null) tasks[t.statusId]?.push(t)
  }
  for (const id of Object.keys(tasks)) tasks[id] = byPosition(tasks[id]!)
  return { visible: statuses.filter((s) => !s.hidden), hidden: statuses.filter((s) => s.hidden), tasks }
}

/** Where an item lands: the neighbor ids the server takes, and the position to show meanwhile. */
export interface Placement<Neighbor extends string | null = string | null> {
  before: Neighbor
  after: Neighbor
  position: string
}

/**
 * Where an item lands at `index` in a list it isn't part of (yet): the neighbor ids the
 * server takes (`before` sorts before it, `after` after it) and the position to show meanwhile.
 */
export const placement = <T extends { readonly id: string; readonly position: string }>(
  list: ReadonlyArray<T>,
  index: number,
): Placement => {
  const prev = index > 0 ? list[index - 1] : undefined
  const next = list[index]
  return {
    before: prev?.id ?? null,
    after: next?.id ?? null,
    position: positionBetween(prev?.position ?? null, next?.position ?? null),
  }
}

/**
 * Where a new item lands at the end of a list: after its last position, in whatever order the list
 * is shown. It names no neighbor, which the server reads as "append", so a card still being created
 * (whose id the server doesn't know yet) is never sent.
 */
export const placementAtEnd = <T extends { readonly position: string }>(
  list: ReadonlyArray<T>,
): Placement<null> => {
  const last = list.reduce<string | null>((max, t) => (max === null || t.position > max ? t.position : max), null)
  return { before: null, after: null, position: positionBetween(last, null) }
}

export const projectsOf =(state: BoardState, workspaceId: string): Project[] =>
  Object.values(state.projects)
    .filter((p) => p.workspaceId === workspaceId && p.archivedAt === null)
    .sort((a, b) => a.name.localeCompare(b.name))

export const projectByKey = (state: BoardState, key: string): Project | undefined => {
  const upper = key.toUpperCase()
  return Object.values(state.projects).find((p) => p.key === upper)
}

export const taskByKey = (state: BoardState, projectKey: string, number: number): Task | undefined => {
  const project = projectByKey(state, projectKey)
  if (!project) return undefined
  return Object.values(state.tasks).find((t) => t.projectId === project.id && t.number === number)
}

/** A task with its status, as a task key in rendered text shows it. */
export interface KeyedTask {
  readonly task: Task
  readonly status: Status | undefined
}

const byKey = new WeakMap<BoardState["tasks"], ReadonlyMap<string, Task>>()

/** The board's tasks by their key ("CEL-3"), built once per board state (every change makes a new `tasks`). */
export const tasksByKey = (state: BoardState): ReadonlyMap<string, Task> => {
  let index = byKey.get(state.tasks)
  if (!index) {
    index = new Map(Object.values(state.tasks).map((t) => [t.key, t]))
    byKey.set(state.tasks, index)
  }
  return index
}

/** A task by its whole key ("CEL-3"): what a task key in rendered text links to. */
export const taskOfKey = (state: BoardState, key: string): Task | undefined => tasksByKey(state).get(key)

/**
 * The project keys task keys in rendered text can name, sorted, as one string ("CEL THAI"): a value
 * that only changes when a project's key does, so markdown parsed with it isn't parsed again on every
 * board change.
 */
export const projectKeysOf = (state: BoardState): string =>
  Object.values(state.projects)
    .map((p) => p.key)
    .sort()
    .join(" ")
