// Who made a task and who changed it last, on a card, a list row and a task's preview: "You created ·
// Claude Code · T3 Code changed 4 min ago". An agent is named by its source (CEL-232).
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Task } from "@cello/contract/entities"
import { authorName } from "../lib/author.ts"
import { formatDay, relativeTime } from "../lib/format.ts"
import { useNow } from "../lib/useNow.ts"

/** "You created Mar 3", or "You created · Codex changed 4 min ago"; "commented" when the last change was a comment. */
export const provenanceLine = (board: Pick<BoardState, "actors">, task: Task, now: number): string => {
  const created = authorName(board, task.createdByActorId)
  if (task.version <= 1 || task.updatedByActorId === null) return `${created} created ${formatDay(task.createdAt, now)}`
  const changed = authorName(board, task.updatedByActorId)
  const verb = task.lastCommentAt !== null && task.lastCommentAt >= task.updatedAt ? "commented" : "changed"
  return `${created} created · ${changed === created ? "" : `${changed} `}${verb} ${relativeTime(task.updatedAt, now)}`
}

export function ProvenanceLine({ task, board }: { task: Task; board: BoardState }) {
  const now = useNow()
  return (
    <span className="truncate text-xs text-faint" data-provenance>
      {provenanceLine(board, task, now)}
    </span>
  )
}

/** A list row's "Created" column: who and when. */
export function RowCreated({ task, board }: { task: Task; board: BoardState }) {
  const now = useNow()
  return (
    <span className="w-28 shrink-0 truncate text-right text-xs text-muted" data-provenance>
      <span className="sr-only">Created by </span>
      {authorName(board, task.createdByActorId)} · {formatDay(task.createdAt, now)}
    </span>
  )
}
