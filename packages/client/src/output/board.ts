// What the `cello column`, `cello project`, `cello workspace`, `cello comment` and `cello activity` commands print,
// shared with the MCP tools (CEL-244): one text, two doors.
import type { Comment, Project, Snapshot, Status, Workspace } from "@cello/contract/entities"
import { STATUS_KIND_NAMES } from "@cello/contract/entities"
import type { ActivityPage } from "@cello/contract/views"
import { type ActivityTarget, activityRows } from "../activity.ts"
import { commentStart } from "./comments.ts"
import { ago, author, columns } from "./format.ts"

type Written<A> = { readonly result: A; readonly seq: number | null }

const kindName = (category: string) => (STATUS_KIND_NAMES as Record<string, string | undefined>)[category] ?? category

/** A column on one line: "Review · Active · hidden". */
export const columnLine = (status: Status): string => `${status.name} · ${kindName(status.category)}${status.hidden ? " · hidden" : ""}`

/** `cello column list`: the workspace's columns in order, each one's kind, the hidden ones marked. */
export const columnListText = (statuses: ReadonlyArray<Status>): string =>
  columns(statuses.map((s) => [s.name, kindName(s.category), s.hidden ? "hidden" : ""])).join("\n")

export const columnCreatedText = (written: Written<Status>): string => `Created column ${columnLine(written.result)}`

export const columnEditedText = (written: Written<Status>): string =>
  written.seq === null ? `Column ${written.result.name} is already like that.` : `Updated column ${columnLine(written.result)}`

export const columnDeletedText = (written: Written<Status>, movedTo: Status | null): string =>
  `Deleted column ${written.result.name}${movedTo === null ? "" : `; its tasks are in ${movedTo.name} now.`}`

export const projectCreatedText = (project: Project): string =>
  `Created project ${project.key} · ${project.name} (tasks ${project.key}-1, ${project.key}-2, …)`

export const projectEditedText = (written: Written<Project>): string =>
  written.seq === null ? `Project ${written.result.key} is already like that.` : `Updated project ${written.result.key} · ${written.result.name}`

export const workspaceCreatedText = (workspace: Workspace): string => `Created workspace ${workspace.name}`

export const commentEditedText = (key: string, written: Written<Comment>): string =>
  written.seq === null ? `Your comment on ${key} already says that.` : `Edited your comment on ${key}: "${commentStart(written.result.body)}"`

export const commentDeletedText = (key: string, comment: Comment): string => `Deleted your comment on ${key}: "${commentStart(comment.body)}"`

const byId = <T extends { readonly id: string }>(rows: ReadonlyArray<T>) => Object.fromEntries(rows.map((r) => [r.id, r]))

const namesOf = (board: Snapshot) => ({
  actors: byId(board.actors),
  statuses: byId(board.statuses),
  labels: byId(board.labels),
  milestones: byId(board.milestones ?? []),
  documents: byId(board.documents),
})

/** The keys of the tasks a page of activity is about, for their links. */
export const activityTaskKeys = (page: ActivityPage, board: Snapshot): ReadonlyArray<string> => {
  const tasks = byId(board.tasks)
  return activityRows(page.events, namesOf(board)).flatMap((r) => (r.target.kind === "task" && tasks[r.target.taskId] ? [tasks[r.target.taskId]!.key] : []))
}

/**
 * `cello activity`: a row per change, newest first (one person's quick run of changes to a task is one row): when,
 * who, what it was about, and what happened. `more` names how to get the next, older page.
 */
export const activityText = (page: ActivityPage, board: Snapshot, now: number, more: (next: number) => string): string => {
  const names = namesOf(board)
  const tasks = byId(board.tasks)
  const about = (target: ActivityTarget): string => {
    switch (target.kind) {
      case "task":
        return tasks[target.taskId]?.key ?? "a task"
      case "document":
        return `"${names.documents[target.document.id]?.title ?? target.document.title}"`
      case "milestone":
        return `milestone ${names.milestones[target.milestoneId]?.name ?? ""}`.trim()
      case "column":
        return `column ${names.statuses[target.statusId]?.name ?? ""}`.trim()
    }
  }
  const rows = activityRows(page.events, names)
  if (rows.length === 0) return "No activity yet."
  const lines = columns(rows.map((r) => [
    ago(r.ts, now),
    author(board.actors, r.actorId),
    about(r.target),
    r.quote === null ? r.text : `${r.text}: "${r.quote}"`,
  ]))
  return [...lines, ...(page.next === null ? [] : [more(page.next)])].join("\n")
}
