// Which board events get an agent cursor, and what kind of step each one plays. Pure.
import type { CelloEvent } from "@cello/contract/events"
import { commentGist } from "@cello/domain/comment"
import type { StepKind } from "./pacing.ts"

/** What an agent did to a card, before the board decides how to show it. */
export interface Change {
  /**
   * The agent actor: the server keeps one per source ("Claude Code · T3 Code", "Codex", "CLI"), so it's
   * one cursor per source, and the changes of every thread from that tool queue on it (CEL-232).
   */
  readonly lane: string
  readonly actorId: string
  /** The task. */
  readonly card: string
  readonly kind: StepKind
  /** What a bubble says: the start of a comment. */
  readonly note: string | null
}

/**
 * The change an event shows on `projectId`'s board, or null for none. Only agents get a cursor: the
 * human's own changes, from this tab or any other, don't.
 */
export const changeOf = (e: CelloEvent, projectId: string, isAgent: (actorId: string) => boolean): Change | null => {
  if (e.projectId !== projectId || !isAgent(e.actorId)) return null
  const change = (card: string, kind: StepKind, note: string | null = null): Change => ({ lane: e.actorId, actorId: e.actorId, card, kind, note })
  switch (e.type) {
    case "task.created":
      return change(e.task.id, "create")
    case "task.moved":
      return change(e.id, "move")
    case "task.updated":
      return change(e.id, "title" in e.after ? "title" : "field")
    case "task.labels_changed":
      return change(e.id, "field")
    case "comment.added":
      return change(e.comment.taskId, "comment", excerpt(commentGist(e.comment)))
    default:
      return null
  }
}

const EXCERPT = 60

/** The first line of some markdown as plain text, cut at a word near 60 characters: what a bubble shows. */
export const excerpt = (markdown: string): string => {
  const line = markdown.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? ""
  const text = line.replace(/^#+\s*/, "").replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim()
  if (text.length <= EXCERPT) return text
  const cut = text.slice(0, EXCERPT)
  const space = cut.lastIndexOf(" ")
  return `${(space > 20 ? cut.slice(0, space) : cut).trim()}…`
}
