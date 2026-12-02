// Small text helpers shared by the commands' output.
import { describeEvent, type HistoryNames } from "../history.ts"
import type { Status, Task } from "@cello/contract/entities"
import { nameOf } from "@cello/domain/names"
import type { StreamedEvent } from "@cello/contract/events"

/** "just now", "3m ago", "2h ago", "4d ago". */
export const ago = (ts: number, now: number): string => {
  const seconds = Math.max(0, Math.round((now - ts) / 1000))
  if (seconds < 60) return "just now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

export { andList, plural } from "@cello/domain/words"

/** Pads each column but the last to its widest cell. */
export const columns = (rows: ReadonlyArray<ReadonlyArray<string>>): string[] => {
  const widths: number[] = []
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)))
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  ").trimEnd())
}

/** "2026-11-15 12:00", in local time. */
export const localTime = (ts: number): string => {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** What a command knows by id: the statuses its rows name. */
export interface Names {
  readonly statuses: ReadonlyArray<Status>
}

export const statusName = (names: Names, id: string) => nameOf(names.statuses, id)

export const taskRows = (names: Names, tasks: ReadonlyArray<Task>) => columns(tasks.map((t) => [t.key, statusName(names, t.statusId), t.title]))

export const taskLine = (names: Names, task: Task) => `${task.key}  ${statusName(names, task.statusId)}  ${task.title}`

/** Who did something: the actor's name, which for an agent is the source it called from (CEL-232). */
export const author = (actors: ReadonlyArray<{ readonly id: string; readonly name: string }>, actorId: string): string =>
  actors.find((a) => a.id === actorId)?.name ?? "Someone"

/**
 * One row of a task's history or the project's recent activity: [when, text]. An event this build can't
 * read (a newer server's, CEL-135, CEL-150) may have no time: its text says so.
 */
export const eventCells = (event: StreamedEvent, now: number, historyNames: HistoryNames): [string, string] => [
  event.ts === undefined ? "" : ago(event.ts, now),
  describeEvent(event, historyNames),
]
