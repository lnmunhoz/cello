// Pure rules for Chat home and the centered thread's docked board (CEL-153, slice 6):
// touched keys from committed writes, following the project the chat works in, grouped list
// ordering (opening hidden columns that hold touched tasks in their natural position), pending
// column targets from an open approval card, and URL/storage persistence.
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { ListGroup } from "@cello/client/sync/list"
import { boardColumns, statusesOf } from "@cello/client/sync/selectors"
import type { Status } from "@cello/contract/entities"
import type { ApprovalRequested, ChatItem } from "@cello/domain/chat"
import { formatTaskKey, isValidProjectKey, parseTaskKey } from "@cello/domain/taskKey"
import type { WidthRule } from "../lib/resize.ts"

export type DockedBoardView = "list" | "board"

export const DOCKED_VIEW_KEY = "cello:chat-docked-view"
export const DOCKED_WIDTH_KEY = "cello:chat-docked-width"

/** In px. Docked board beside a centered thread (~520px default, leaving room for the 700px measure). */
export const DOCKED_WIDTH: WidthRule = { initial: 520, min: 340, max: 760, minRest: 420, step: 32 }

export const readDockedView = (stored: string | null): DockedBoardView => (stored === "board" ? "board" : "list")
export const writeDockedView = (view: DockedBoardView): string => view

export interface ChatRouteSearch {
  readonly project?: string
}

/** Validates `/chat?project=KEY` and `/chat/$sessionId?project=KEY`: keeps only a valid project key, uppercased. */
export const parseChatSearch = (search: Record<string, unknown>): ChatRouteSearch => {
  if (typeof search.project !== "string") return {}
  const key = search.project.trim().toUpperCase()
  return isValidProjectKey(key) ? { project: key } : {}
}

export interface TouchedTask {
  readonly key: string
  readonly action: string
  readonly summary: string
  readonly tool: string
}

/** Maps a write tool name and item summary to a concise label for docked list rows ("Created", "Moved", "Changed"…). */
export const touchedActionLabel = (tool: string, summary: string): string => {
  switch (tool) {
    case "task_create":
      return "Created"
    case "task_change":
      return /^Moved\b/i.test(summary) ? "Moved" : "Changed"
    case "task_comment":
      return "Commented"
    case "task_archive":
      return "Archived"
    default:
      return "Updated"
  }
}

/** Tasks the chat has committed writes to in this thread, keyed by uppercase task key (latest write wins). */
export const touchedTasksOf = (items: ReadonlyArray<ChatItem>): Map<string, TouchedTask> => {
  const touched = new Map<string, TouchedTask>()
  for (const item of items) {
    if (item.kind !== "tool" || item.items === null) continue
    for (const entry of item.items.done) {
      const key = entry.key.trim().toUpperCase()
      if (!key) continue
      touched.set(key, {
        key,
        action: touchedActionLabel(item.tool, entry.summary),
        summary: entry.summary,
        tool: item.tool,
      })
    }
  }
  return touched
}

/** The touched tasks and the write results they came from, so a page can keep them while a reply streams. */
export interface TouchedCache {
  readonly results: ReadonlyArray<object>
  readonly touched: ReadonlyMap<string, TouchedTask>
}

export const UNTOUCHED: TouchedCache = { results: [], touched: new Map() }

/** `touchedTasksOf`, rebuilt only when a write's result changes; otherwise `cache` itself comes back. */
export const syncTouched = (cache: TouchedCache, items: ReadonlyArray<ChatItem>): TouchedCache => {
  const results = items.flatMap((item) => (item.kind === "tool" && item.items !== null ? [item.items] : []))
  if (results.length === cache.results.length && results.every((result, i) => result === cache.results[i])) return cache
  return results.length === 0 ? UNTOUCHED : { results, touched: touchedTasksOf(items) }
}

/** Total committed writes across all write rows in a thread's items. */
export const committedWriteCount = (items: ReadonlyArray<ChatItem>): number => {
  let count = 0
  for (const item of items) {
    if (item.kind === "tool" && item.items !== null) count += item.items.done.length
  }
  return count
}

export interface LatestWriteRef {
  /** Unique id (`toolUseId:KEY`) so manual project picks hold until a newer write arrives. */
  readonly id: string
  readonly key: string
  readonly projectKey: string
}

/** The most recent committed write whose project still exists in `validKeys`, or null. */
export const latestWriteRef = (items: ReadonlyArray<ChatItem>, validKeys: ReadonlySet<string>): LatestWriteRef | null => {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind !== "tool" || item.items === null) continue
    for (let j = item.items.done.length - 1; j >= 0; j--) {
      const parsed = parseTaskKey(item.items.done[j]!.key)
      if (parsed && validKeys.has(parsed.projectKey)) {
        const key = formatTaskKey(parsed.projectKey, parsed.number)
        return { id: `${item.toolUseId}:${key}`, key, projectKey: parsed.projectKey }
      }
    }
  }
  return null
}

export interface DockedProjectState {
  readonly key: string | null
  readonly seenWriteId: string | null
}

/**
 * Follows new writes to another project while letting manual picks hold until the next new write arrives.
 * Returns the exact same object reference when nothing changed.
 */
export const syncDockedProject = (
  current: DockedProjectState,
  next: { readonly latestWrite: LatestWriteRef | null; readonly validKeys: ReadonlySet<string> },
): DockedProjectState => {
  const { latestWrite, validKeys } = next
  if (latestWrite === null || latestWrite.id === current.seenWriteId || !validKeys.has(latestWrite.projectKey)) {
    return current
  }
  return { key: latestWrite.projectKey, seenWriteId: latestWrite.id }
}

/** Resolves which project the docked board shows: picked project, else latest write's, else open card's, else first project. */
export const resolveDockedProject = ({
  pickedKey,
  latestWrite,
  openCard,
  projects,
}: {
  readonly pickedKey: string | null
  readonly latestWrite: { readonly projectKey: string } | null
  readonly openCard: ApprovalRequested | null
  readonly projects: ReadonlyArray<{ readonly key: string }>
}): string | null => {
  const byUpper = new Map(projects.map((p) => [p.key.toUpperCase(), p.key]))
  if (pickedKey !== null) {
    const found = byUpper.get(pickedKey.toUpperCase())
    if (found) return found
  }
  if (latestWrite !== null) {
    const found = byUpper.get(latestWrite.projectKey.toUpperCase())
    if (found) return found
  }
  if (openCard !== null) {
    for (const row of openCard.rows) {
      if (row.key === null) continue
      const parsed = parseTaskKey(row.key)
      if (!parsed) continue
      const found = byUpper.get(parsed.projectKey)
      if (found) return found
    }
  }
  return projects[0]?.key ?? null
}

const hasTouched = (tasks: ReadonlyArray<{ readonly key: string }>, touchedKeys: ReadonlySet<string>): boolean =>
  touchedKeys.size > 0 && tasks.some((t) => touchedKeys.has(t.key.toUpperCase()))

/**
 * Groups for the docked grouped list: visible statuses plus any hidden status holding a chat-touched task
 * appear first in their natural position order, followed by untouched hidden statuses folded at the end.
 */
export const dockedListGroups = (
  board: BoardState,
  workspaceId: string,
  projectId: string,
  touchedKeys: ReadonlySet<string>,
): ListGroup[] => {
  const statuses = statusesOf(board, workspaceId)
  const columns = boardColumns(board, workspaceId, projectId)
  const promoted: ListGroup[] = []
  const folded: ListGroup[] = []
  for (const status of statuses) {
    const tasks = columns.tasks[status.id] ?? []
    const group: ListGroup = { status, tasks }
    if (!status.hidden || hasTouched(tasks, touchedKeys)) promoted.push(group)
    else folded.push(group)
  }
  return [...promoted, ...folded]
}

/** Whether a docked list group starts collapsed: user choice wins; otherwise hidden groups open only when touched. */
export const isDockedGroupCollapsed = (
  group: ListGroup,
  chosen: Readonly<Record<string, boolean>>,
  touchedKeys: ReadonlySet<string>,
): boolean => chosen[group.status.id] ?? (group.status.hidden && !hasTouched(group.tasks, touchedKeys))

export interface HiddenTouchedColumn {
  readonly status: Status
  readonly total: number
  readonly touched: number
}

/** Hidden board columns that contain tasks touched by this chat, for the Board view's "Show here" note. */
export const hiddenTouchedSummary = (
  board: BoardState,
  workspaceId: string,
  projectId: string,
  touchedKeys: ReadonlySet<string>,
): HiddenTouchedColumn[] => {
  if (touchedKeys.size === 0) return []
  const columns = boardColumns(board, workspaceId, projectId)
  const summary: HiddenTouchedColumn[] = []
  for (const status of columns.hidden) {
    const tasks = columns.tasks[status.id] ?? []
    const touched = tasks.filter((t) => touchedKeys.has(t.key.toUpperCase())).length
    if (touched > 0) summary.push({ status, total: tasks.length, touched })
  }
  return summary
}

/** Target column names for tasks referenced in an open approval card (uppercase task key -> destination column). */
export const pendingColumnTargetsOf = (openCard: ApprovalRequested | null): Map<string, string> => {
  const targets = new Map<string, string>()
  if (openCard === null) return targets
  for (const row of openCard.rows) {
    if (row.key === null) continue
    const move = row.changes.find((c) => c.field === "column" && c.to !== null)
    if (move?.to) targets.set(row.key.trim().toUpperCase(), move.to)
  }
  return targets
}
