// Chat home's docked board follows what a chat turn made (CEL-254): once the turn ends, one jump to the biggest thing
// it made (a milestone, else a page, else the one task it created), or a Go to pill when you were using the pane.
// At the turn's end, not as each write lands: by then the milestone a turn makes after its tasks is known too.
import type { ChatItem, WriteRef } from "@cello/domain/chat"
import { formatTaskKey, parseTaskKey } from "@cello/domain/taskKey"

export type PaneTarget =
  | WriteRef
  | { readonly kind: "task"; readonly key: string; readonly projectKey: string; readonly number: number }
  /** Several tasks made outside a milestone: the list stays, scrolled to them, and they flash. */
  | { readonly kind: "tasks"; readonly keys: ReadonlyArray<string> }

/** What the last turn made, biggest first: a milestone, else a page, else the one task it created, else the tasks. */
export const turnTarget = (items: ReadonlyArray<ChatItem>): PaneTarget | null => {
  let milestone: WriteRef | null = null
  let doc: WriteRef | null = null
  const made: string[] = []
  for (const item of items.slice(items.findLastIndex((i) => i.kind === "user") + 1)) {
    if (item.kind !== "tool") continue
    if (item.ref?.kind === "milestone") milestone = item.ref
    if (item.ref?.kind === "doc") doc = item.ref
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

export interface TurnWatch {
  readonly sessionId: string | null
  readonly running: boolean
}

/** A turn starting or ending in the same thread; opening another thread is neither. */
export const turnStep = (prev: TurnWatch, next: TurnWatch): "started" | "ended" | null => {
  if (prev.sessionId !== next.sessionId || prev.running === next.running) return null
  return next.running ? "started" : "ended"
}

/** The pill's words: "Go to Brainstorming", "Go to CEL-7", "Go to 3 new tasks". */
export const targetLabel = (target: PaneTarget): string =>
  target.kind === "task" ? target.key : target.kind === "tasks" ? `${target.keys.length} new tasks` : target.name

/** Follow chat (the docked board's header switch): on unless you turned it off; saved on this device. */
export const FOLLOW_CHAT_KEY = "cello:chat-follow"
export const readFollowChat = (stored: string | null): boolean => stored !== "0"
export const writeFollowChat = (on: boolean): string => (on ? "1" : "0")
