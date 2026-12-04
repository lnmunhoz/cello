// What `cello context` and the `cello task` commands print, shared with the MCP tools (CEL-239): one text, two doors.
import type { Actor, Comment, Label, Milestone, Status, Task } from "@cello/contract/entities"
import type { ProjectContext, TaskDetail, TaskList } from "@cello/contract/views"
import { findMilestone } from "@cello/domain/milestone"
import { nameOf, PRIORITY_LABELS } from "@cello/domain/names"
import { groupReactions } from "@cello/domain/reaction"
import { liveStatuses } from "@cello/domain/status"
import { pagePath } from "@cello/text/document"
import type { HistoryNames } from "../history.ts"
import { commentStart, commentText, type SavedFiles } from "./comments.ts"
import { ago, andList, author, columns, eventCells, type Names, statusName, taskLine, taskRows } from "./format.ts"
import { labelNames } from "./labels.ts"
import { contextMilestones } from "./milestones.ts"

/** Lookup tables for describeEvent: statuses, labels, milestones and actors (sources, CEL-232) by id. */
export const historyNamesOf = (names: {
  readonly statuses: ReadonlyArray<Status>
  readonly labels: ReadonlyArray<Label>
  readonly milestones?: ReadonlyArray<Milestone>
  readonly actors: ReadonlyArray<Actor>
}): HistoryNames => ({
  statuses: Object.fromEntries(names.statuses.map((s) => [s.id, s])),
  labels: Object.fromEntries(names.labels.map((l) => [l.id, l])),
  milestones: Object.fromEntries((names.milestones ?? []).map((m) => [m.id, m])),
  actors: Object.fromEntries(names.actors.map((a) => [a.id, a])),
})

/** `cello context`: the project, the caller, columns, labels, open milestones and recent activity. */
export const contextText = (ctx: ProjectContext, now: number): string => {
  const live = liveStatuses(ctx.statuses)
  const visible = live.filter((s) => !s.hidden).map((s) => s.name)
  const hidden = live.filter((s) => s.hidden).map((s) => s.name)
  const lines = [
    `Project   ${ctx.project.key} · ${ctx.project.name}${ctx.project.repoPath ? ` · ${ctx.project.repoPath}` : ""}`,
    `You       ${ctx.actor.kind === "human" ? `${ctx.actor.name} (human)` : ctx.actor.name}`,
    `Columns   ${visible.join(" · ")}${hidden.length ? ` (hidden: ${hidden.join(", ")})` : ""}`,
    `Labels    ${ctx.labels.map((l) => l.name).join(" · ") || "none yet"}`,
    `Milestones  ${contextMilestones(ctx.openMilestones ?? [], ctx.milestones.length)}`,
  ]
  lines.push("", "Recent activity")
  const names = historyNamesOf(ctx)
  lines.push(...columns(ctx.recent.map(({ event, taskKey }) => {
    const [when, text] = eventCells(event, now, names)
    return [when, taskKey ?? "", text]
  })).map((l) => `  ${l}`))
  if (ctx.recent.length === 0) lines.push("  none yet")
  return lines.join("\n")
}

/** `cello task archive` and `unarchive`: a line per task. */
export const archivedTasksText = (tasks: ReadonlyArray<{ readonly result: Task }>, archived: boolean): string =>
  tasks.map(({ result: t }) => `${archived ? "Archived" : "Restored"} ${t.key}  ${t.title}`).join("\n")

/** `cello task list`: a row per task, or which tasks there are none of. */
export const taskListText = (
  list: TaskList,
  tasks: ReadonlyArray<Task>,
  filters: { readonly status?: string | undefined; readonly milestone?: string | undefined },
): string => {
  if (tasks.length > 0) return taskRows(list, tasks).join("\n")
  const which = filters.status !== undefined ? `${filters.status} tasks` : "open tasks"
  const named = filters.milestone !== undefined
    ? findMilestone(list.milestones, filters.milestone, { projectKey: list.project.key, allowNone: true })
    : undefined
  const inMilestone = named === undefined || !("found" in named) ? "" : named.found === null ? " without a milestone" : ` in milestone ${named.found.name}`
  return `No ${which}${inMilestone} in ${list.project.key}.`
}

/**
 * `cello task get`: the task, its pages (at `httpUrl`), its comments with ids and reactions, and its history.
 * `files` names where each comment screenshot can be opened: a saved file, or its full URL.
 */
export const taskDetailText = (detail: TaskDetail, now: number, where: { readonly httpUrl: string; readonly files: SavedFiles }): string => {
  const { task } = detail
  const labels = labelNames(task, detail.labels)
  const milestone = nameOf(detail.milestones, task.milestoneId, null)
  const changed = task.updatedByActorId === null ? null : author(detail.actors, task.updatedByActorId)
  const lines = [
    `${task.key}  ${task.title}`,
    `Status: ${statusName(detail, task.statusId)} · Priority: ${PRIORITY_LABELS[task.priority]}` +
    `${labels.length ? ` · Labels: ${labels.join(", ")}` : ""}${milestone ? ` · Milestone: ${milestone}` : ""}`,
    `Created by ${author(detail.actors, task.createdByActorId)}, ${ago(task.createdAt, now)}`,
    ...(changed && task.version > 1 ? [`Last changed by ${changed}, ${ago(task.updatedAt, now)}`] : []),
  ]
  if (task.description.trim()) lines.push("", task.description.trim())
  if (detail.documents.length) {
    lines.push("", `Pages (${detail.documents.length})`)
    for (const d of detail.documents) {
      const url = d.projectId === detail.project.id ? `  ${where.httpUrl}${pagePath(detail.project.key, d.slug)}` : ""
      lines.push(`  ${d.title} (${d.kind}, version ${d.version})${url}`)
    }
  }
  if (detail.comments.length) {
    lines.push("", `Comments (${detail.comments.length})`)
    for (const c of detail.comments) {
      // The id is what `cello task react` takes (CEL-77).
      lines.push(`  ${author(detail.actors, c.actorId)} · ${ago(c.createdAt, now)} · id ${c.id}`)
      lines.push(...commentText(c, where.files).split("\n").map((l) => `    ${l}`))
      const chips = groupReactions(c.reactions ?? [], () => false)
      if (chips.length) {
        lines.push(`    Reactions: ${chips.map((chip) => `${chip.emoji} ${chip.reactions.map((r) => author(detail.actors, r.actorId)).join(", ")}`).join(" · ")}`)
      }
    }
  }
  lines.push("", "History")
  const historyNames = historyNamesOf(detail)
  lines.push(...columns(detail.history.map((e) => eventCells(e, now, historyNames))).map((l) => `  ${l}`))
  return lines.join("\n")
}

/** `cello task create`: "Created CEL-4  Backlog  Title  · M3". */
export const createdText = (names: Names & { readonly milestones: ReadonlyArray<Milestone> }, task: Task): string => {
  const milestone = nameOf(names.milestones, task.milestoneId, null)
  return `Created ${taskLine(names, task)}${milestone ? `  · ${milestone}` : ""}`
}

/** `cello task label`: the labels it has now, and what was added and removed; `seq` null when nothing changed. */
export const labelsChangedText = (detail: TaskDetail, task: Task, seq: number | null): string => {
  const now = labelNames(task, detail.labels)
  if (seq === null) return now.length ? `${task.key} already has these labels: ${now.join(", ")}` : `${task.key} already has no labels`
  const added = labelNames({ labelIds: task.labelIds.filter((id) => !detail.task.labelIds.includes(id)) }, detail.labels)
  const removed = labelNames({ labelIds: detail.task.labelIds.filter((id) => !task.labelIds.includes(id)) }, detail.labels)
  const what = [...(added.length ? [`added ${andList(added)}`] : []), ...(removed.length ? [`removed ${andList(removed)}`] : [])]
  return `${task.key} labels: ${now.join(", ") || "none"} (${what.join("; ")})`
}

/** `cello task comment`: "Commented on CEL-3 with 2 images". */
export const commentedText = (key: string, images: number): string =>
  `Commented on ${key.toUpperCase()}${images === 0 ? "" : images === 1 ? " with 1 image" : ` with ${images} images`}`

/** Whether `source` wrote a comment: its actor is that source's agent (an agent's actor is its source's, CEL-232). */
export const writtenBy = (detail: TaskDetail, source: string | null) => (comment: Comment): boolean =>
  detail.actors.some((a) => a.id === comment.actorId && a.kind === "agent" && a.client === source)

/**
 * One of `source`'s own comments, which `cello comment edit` and `delete` (and their tools) change: by id, or `last`,
 * its newest. Another's is refused: an agent edits and deletes only what it wrote, as the human does on the board. A
 * string is why there's none.
 */
export const ownComment = (detail: TaskDetail, wanted: string, source: string | null, how: string): Comment | string => {
  const mine = writtenBy(detail, source)
  const last = wanted.toLowerCase() === "last"
  const target = last ? detail.comments.findLast(mine) : detail.comments.find((c) => c.id === wanted)
  const key = detail.task.key
  if (target === undefined) return last ? `You haven't commented on ${key}. ${how}` : `No comment ${wanted} on ${key}. ${how}`
  return mine(target) ? target : `That comment is ${author(detail.actors, target.actorId)}'s: you can edit or delete only your own.`
}

/**
 * The comment `cello task react` means: an id, or `last`, the newest comment another source wrote (an agent's actor
 * is its source's, CEL-232), else the newest. A string is why there's none.
 */
export const reactTarget = (detail: TaskDetail, wanted: string, source: string | null, how: string): Comment | string => {
  const mine = writtenBy(detail, source)
  const last = wanted.toLowerCase() === "last"
  const target = last ? detail.comments.findLast((c) => !mine(c)) ?? detail.comments.at(-1) : detail.comments.find((c) => c.id === wanted)
  if (target !== undefined) return target
  const key = detail.task.key
  return last ? `${key} has no comments yet. ${how}` : `No comment ${wanted} on ${key}. ${how}`
}

/** `cello task react`: what the reaction did; `changed` is false when there was nothing to do. */
export const reactedText = (detail: TaskDetail, target: Comment, emoji: string, remove: boolean, changed: boolean): string => {
  const whose = `${author(detail.actors, target.actorId)}'s comment on ${detail.task.key}`
  return remove
    ? changed ? `Took back your ${emoji} on ${whose}` : `No ${emoji} of yours on ${whose}`
    : changed ? `Reacted ${emoji} to ${whose}: "${commentStart(target.body)}"` : `You had already reacted ${emoji} to ${whose}`
}
