// Task mentions in the chat composer: typing @ suggests tasks, and choosing one puts its key in the message
// (`CEL-12 `), which the model reads and the thread shows as a live link. `@7` finds tasks whose number starts
// with 7; `@CEL-1` keys that start so; words find titles. Open tasks come before finished ones, the picked project's first.

import type { BoardState } from "@cello/client/sync/applyEvents"

/** What a suggestion needs of a task. */
export interface MentionTask {
  readonly key: string
  readonly number: number
  readonly title: string
  readonly projectKey: string
  /** Done or Canceled: listed after the open ones. */
  readonly finished: boolean
  readonly updatedAt: number
}

/** The most suggestions shown at once. */
export const MAX_MENTIONS = 8

/** What follows the @: letters, digits and the key's dash, no spaces. */
export const MENTION_QUERY = /[A-Za-z0-9-]/

/** The tasks to suggest for what's typed after @, best first. `projectKey`: the composer's project, or null for all. */
export const matchMentions = (tasks: ReadonlyArray<MentionTask>, query: string, projectKey: string | null): MentionTask[] => {
  const q = query.trim().toUpperCase()
  const here = (t: MentionTask) => projectKey !== null && t.projectKey.toUpperCase() === projectKey.toUpperCase()
  const scored = tasks.flatMap((t) => {
    const s = score(t, q)
    return s === null ? [] : [{ t, s }]
  })
  return scored
    .sort((a, b) =>
      a.s - b.s ||
      Number(a.t.finished) - Number(b.t.finished) ||
      Number(here(b.t)) - Number(here(a.t)) ||
      (/^\d+$/.test(q) ? a.t.number - b.t.number : b.t.updatedAt - a.t.updatedAt)
    )
    .slice(0, MAX_MENTIONS)
    .map(({ t }) => t)
}

/** How well a task matches, lower is better; null when it doesn't. */
const score = (t: MentionTask, q: string): number | null => {
  if (q === "") return 0
  const number = String(t.number)
  if (/^\d+$/.test(q)) return number === q ? 0 : number.startsWith(q) ? 1 : null
  const key = t.key.toUpperCase()
  if (key === q) return 0
  if (key.startsWith(q)) return 1
  return t.title.toUpperCase().includes(q) ? 2 : null
}

/** What choosing a task puts in the message: its key and a space. */
export const mentionText = (key: string): string => `${key} `

/** The tasks a composer can mention: not archived, in one of `projectIds` (the projects the chat shows). */
export const mentionTasksOf = (board: BoardState, projectIds: ReadonlySet<string>): MentionTask[] =>
  Object.values(board.tasks).flatMap((t) => {
    const project = board.projects[t.projectId]
    if (t.archivedAt !== null || !project || !projectIds.has(project.id)) return []
    const category = board.statuses[t.statusId]?.category
    return [{
      key: t.key,
      number: t.number,
      title: t.title,
      projectKey: project.key,
      finished: category === "completed" || category === "canceled",
      updatedAt: t.updatedAt,
    }]
  })
