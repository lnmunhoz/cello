// The `<board_context>` block each chat message starts with (CEL-153): the board as the panel shows it, from
// board state kept current by the event stream, so the model knows names without a tool call.
import type { BoardState } from "@cello/client/sync/applyEvents"
import { documentBySlug } from "@cello/client/sync/documents"
import { milestonesOf, progressOf } from "@cello/client/sync/milestones"
import { projectsOf, statusesOf, taskOfKey } from "@cello/client/sync/selectors"
import { LABEL_GROUP_NAMES, LABEL_GROUPS } from "@cello/contract/entities"
import { celloTaskLink } from "@cello/release/celloLink"
import type { Flavor } from "@cello/release/flavor"
import type { ChatPage } from "@cello/domain/chat"

/** What the panel was showing when the message was sent. */
export interface ChatScope {
  readonly workspaceId: string
  /** null for all projects. */
  readonly projectKey: string | null
  readonly taskKey: string | null
  /** The milestone or doc page it was sent from (CEL-252); left out or null for none. */
  readonly page?: ChatPage | null
}

/** Text goes in as data: on one line and without angle brackets, it can't close the block or open another. */
export const plain = (text: string) => text.replaceAll(/[<>]/g, "").replaceAll(/\s*[\r\n]+\s*/g, " ")

/** "2026-12-01 22:00". */
const localTime = (now: number, timeZone: string) =>
  new Date(now).toLocaleString("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })

export const boardContext = (state: BoardState, scope: ChatScope, now: number, timeZone: string, flavor: Flavor): string => {
  const workspace = state.workspaces[scope.workspaceId]
  const projects = projectsOf(state, scope.workspaceId)
  // Only a live project of this workspace: an archived or foreign one reads as none.
  const project = scope.projectKey === null ? undefined : projects.find((p) => p.key === scope.projectKey?.toUpperCase())
  const lines = [
    `Now: ${localTime(now, timeZone)} (${timeZone})`,
    `Workspace: ${plain(workspace?.name ?? "")}`,
    `Projects: ${projects.map((p) => `${p.key} · ${plain(p.name)}`).join(", ")}`,
    project ? `Current project: ${project.key}` : "Current project: none (all projects); work out the project from context and ask only if ambiguous",
    `Columns: ${statusesOf(state, scope.workspaceId).map((s) => `${plain(s.name)}${s.hidden ? " (hidden)" : ""}`).join(", ")}`,
  ]
  if (project) {
    const labels = Object.values(state.labels).filter((l) => l.projectId === project.id && l.archivedAt === null)
    const groups = LABEL_GROUPS.flatMap((group) => {
      const names = labels.filter((l) => l.group === group).map((l) => plain(l.name)).sort()
      return names.length ? [`${LABEL_GROUP_NAMES[group]}: ${names.join(", ")}`] : []
    })
    lines.push(`Labels: ${groups.join(" · ") || "none"}`)
    const open = milestonesOf(state, project.id).open.map((m) => {
      const progress = progressOf(state, scope.workspaceId, project.id, m.id)
      return `${plain(m.name)} (${progress.done} of ${progress.total} done, ${progress.percent}%)`
    })
    lines.push(`Open milestones: ${open.join(", ") || "none"}`)
  }
  const page = project && scope.page ? pageLine(state, scope.workspaceId, project.id, scope.page) : null
  if (page !== null) lines.push(page)
  if (scope.taskKey !== null) {
    const task = taskOfKey(state, scope.taskKey.toUpperCase())
    lines.push(`Open in the viewer: ${task ? `${task.key} "${plain(task.title)}" (${celloTaskLink(task.key, flavor)})` : plain(scope.taskKey)}`)
  }
  return ["<board_context>", ...lines, "</board_context>"].join("\n")
}

/** The page line, for a milestone or doc of the current project that the board has; null otherwise. */
const pageLine = (state: BoardState, workspaceId: string, projectId: string, page: ChatPage): string | null => {
  if (page.kind === "milestone") {
    const milestone = state.milestones[page.id]
    if (milestone?.projectId !== projectId) return null
    const progress = progressOf(state, workspaceId, projectId, milestone.id)
    return `Open page: milestone "${plain(milestone.name)}" (${progress.done} of ${progress.total} done, ${progress.percent}%); "this milestone" means it`
  }
  const doc = documentBySlug(state, projectId, page.slug)
  return doc ? `Open page: doc "${plain(doc.title)}" (${plain(doc.slug)}); "this doc" means it` : null
}
