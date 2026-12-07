// Chat home's docked board follows what a chat turn made (CEL-254): once the turn ends, one jump to the biggest thing
// it made (a milestone, else a page, else the one task it created), or a Go to pill when you were using the pane.
// At the turn's end, not as each write lands: by then the milestone a turn makes after its tasks is known too.
import type { ChatItem, WriteRef } from "@cello/domain/chat"
import { formatTaskKey, parseTaskKey } from "@cello/domain/taskKey"

type TaskTarget = { readonly kind: "task"; readonly key: string; readonly projectKey: string; readonly number: number }

export type PaneTarget =
  | WriteRef
  | TaskTarget
  /** Several tasks made outside a milestone: the list stays, scrolled to them, and they flash. */
  | { readonly kind: "tasks"; readonly keys: ReadonlyArray<string> }

/**
 * What the last turn made, biggest first: a milestone, else a page, else the one task it created, else the tasks.
 * Only what it made: a milestone it edited or closed, or a page it published again, stays a link on its row.
 */
export const turnTarget = (items: ReadonlyArray<ChatItem>): PaneTarget | null => {
  let milestone: WriteRef | null = null
  let doc: WriteRef | null = null
  const made: string[] = []
  for (const item of items.slice(items.findLastIndex((i) => i.kind === "user") + 1)) {
    if (item.kind !== "tool") continue
    if (item.ref?.created && item.ref.kind === "milestone") milestone = item.ref
    if (item.ref?.created && item.ref.kind === "doc") doc = item.ref
    if (item.tool === "task_create" && item.items !== null) made.push(...item.items.done.map((d) => d.key.toUpperCase()))
  }
  if (milestone !== null) return milestone
  if (doc !== null) return doc
  if (made.length > 1) return { kind: "tasks", keys: made }
  const one = made.length === 1 ? parseTaskKey(made[0]!) : null
  return one === null ? null : { kind: "task", key: formatTaskKey(one.projectKey, one.number), ...one }
}

/** Jump only when following, where jumping is allowed (not the floating chat), and you left the pane alone this turn. */
export const followDecision = (
  target: PaneTarget | null,
  { follow, auto, interacted }: { readonly follow: boolean; readonly auto: boolean; readonly interacted: boolean },
): "jump" | "pill" | null => (target === null ? null : follow && auto && !interacted ? "jump" : "pill")

/** The thread and whether a reply runs (a send still on its way counts), and how many items it had when that began. */
export interface TurnWatch {
  readonly sessionId: string | null
  readonly running: boolean
  readonly from: number
}

/**
 * `reset`: a turn started, or another thread opened (running or not); what the last turn left is cleared.
 * `ended`: the turn is over, with what it made since it began, so a send that failed or was stopped before its
 * message landed makes nothing. null: nothing changed.
 */
export const turnStep = (
  prev: TurnWatch,
  now: { readonly sessionId: string | null; readonly running: boolean },
  items: ReadonlyArray<ChatItem>,
): { readonly watch: TurnWatch; readonly step: "reset" | "ended"; readonly target: PaneTarget | null } | null => {
  if (prev.sessionId === now.sessionId && prev.running === now.running) return null
  if (prev.sessionId !== now.sessionId || now.running) return { watch: { ...now, from: items.length }, step: "reset", target: null }
  return { watch: { ...now, from: prev.from }, step: "ended", target: turnTarget(items.slice(prev.from)) }
}

/** Where a milestone, page or task lives on the board. */
export const paneRoute = (
  target:
    | { readonly kind: "milestone"; readonly projectKey: string; readonly id: string }
    | { readonly kind: "doc"; readonly projectKey: string; readonly slug: string }
    | { readonly kind: "task"; readonly projectKey: string; readonly number: number },
) =>
  target.kind === "milestone"
    ? { to: "/$projectKey/milestones/$milestoneId" as const, params: { projectKey: target.projectKey, milestoneId: target.id } }
    : target.kind === "doc"
      ? { to: "/$projectKey/pages/$slug" as const, params: { projectKey: target.projectKey, slug: target.slug } }
      : { to: "/$projectKey/$number" as const, params: { projectKey: target.projectKey, number: String(target.number) } }

/** The pill's words: "Go to Brainstorming", "Go to CEL-7", "Go to 3 new tasks". */
export const targetLabel = (target: PaneTarget): string =>
  target.kind === "task" ? target.key : target.kind === "tasks" ? `${target.keys.length} new tasks` : target.name

/** Follow chat (the docked board's header switch): on unless you turned it off; saved on this device. */
export const FOLLOW_CHAT_KEY = "cello:chat-follow"
export const readFollowChat = (stored: string | null): boolean => stored !== "0"
export const writeFollowChat = (on: boolean): string => (on ? "1" : "0")
