import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Task } from "@cello/contract/entities"
import { useAtomValue } from "@effect/atom-react"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import { historyFamily } from "../lib/cello.ts"
import { relativeTime } from "../lib/format.ts"
import { describeEvent } from "@cello/client/history"
import { isReadable } from "@cello/contract/events"
import { authorName } from "../lib/author.ts"

/** A plain list of what happened to the task, from task.history. */
export function History({ board, task }: { board: BoardState; task: Task }) {
  const result = useAtomValue(historyFamily(task.id))
  const events = AsyncResult.isSuccess(result) ? [...result.value].reverse() : []
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-2">
      <h3 id="history-heading" className="text-[13px] font-semibold">
        History
      </h3>
      <ol className="flex flex-col gap-1.5">
        {events.map((e) => (
          <li key={e.seq} className="flex items-baseline gap-2 text-xs text-muted">
            <i aria-hidden className="size-1.5 shrink-0 translate-y-[-1px] rounded-full bg-line-strong" />
            {/* Who did it: You, or the source an agent's change came from (CEL-232). An event this build can't read
                (a newer server's, CEL-135) says only that a change happened. */}
            {isReadable(e) ? (
              <span data-history-event={e.type}>{describeEvent(e, board, authorName(board, e.actorId))}</span>
            ) : (
              <span data-history-event="unreadable">{describeEvent(e, board)}</span>
            )}
            {e.ts === undefined ? null : <span className="text-faint">· {relativeTime(e.ts)}</span>}
          </li>
        ))}
      </ol>
    </section>
  )
}
