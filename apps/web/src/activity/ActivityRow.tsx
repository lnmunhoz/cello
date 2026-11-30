// One row of the Activity tab (CEL-45): who, what they did, and what it was done to, then when. One line,
// plus the comment's first line when the row has a comment. A task row opens the task beside the feed;
// a doc row its page; a milestone row its page. A column row isn't a link.
import type { ActivityRow as Row } from "@cello/client/activity"
import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Project } from "@cello/contract/entities"
import { Link } from "@tanstack/react-router"
import { Columns3Icon, FileTextIcon, MilestoneIcon } from "lucide-react"
import { motion } from "motion/react"
import type { ReactNode } from "react"
import { StatusIcon } from "../components/ui/StatusIcon.tsx"
import { authorName } from "../lib/author.ts"
import { relativeTime } from "../lib/format.ts"
import { duration, layoutTransition } from "../lib/motion.ts"
import type { ActivitySearch } from "./source.ts"

const rowLook =
  "group relative flex w-full flex-col justify-center gap-0.5 rounded-md px-2 py-2 text-[13px] leading-5 outline-none hover:bg-hover focus-visible:bg-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset data-current:bg-selected"

/** How long a row that grew with a live change stays lit: long enough to catch the eye from across the screen. */
const FLASH_MS = duration.slow * 6

export function ActivityRow({ row, board, project, now, openNumber, search }: {
  row: Row
  board: BoardState
  project: Project
  now: number
  /** The task open beside the feed, if any. */
  openNumber: number | undefined
  /** The feed's filter, kept when a task opens. */
  search: ActivitySearch
}) {
  const { target } = row
  const task = target.kind === "task" ? board.tasks[target.taskId] : undefined
  const status = task ? board.statuses[task.statusId] : undefined
  const milestone = target.kind === "milestone" ? board.milestones[target.milestoneId] : undefined

  const icon = target.kind === "task"
    ? (status ? <StatusIcon category={status.category} color={status.color} /> : null)
    : target.kind === "document"
    ? <FileTextIcon aria-hidden className="size-3.5" />
    : target.kind === "milestone"
    ? <MilestoneIcon aria-hidden className="size-3.5" />
    : <Columns3Icon aria-hidden className="size-3.5" />

  const body = (
    <>
      <span className="flex min-w-0 items-center gap-2.5 max-md:items-start">
        <span className="flex h-5 w-3.5 shrink-0 items-center justify-center text-faint">{icon}</span>
        {/* One line; on a phone two, so the task still shows after a long verb. */}
        <span className="min-w-0 flex-1 max-md:line-clamp-2 md:truncate" data-activity-text>
          <span className="font-medium text-ink">{authorName(board, row.actorId)}</span> <span className="text-muted">{row.text}</span>
          {target.kind === "task" ? (
            <>
              {" "}
              {task ? (
                <>
                  <span className="text-xs text-muted tabular-nums">{task.key}</span>{" "}
                  <span className="font-medium text-ink decoration-line-strong underline-offset-2 group-hover:underline">{task.title}</span>
                </>
              ) : (
                <span className="text-muted">a task</span>
              )}
            </>
          ) : null}
        </span>
        <time dateTime={new Date(row.ts).toISOString()} title={new Date(row.ts).toLocaleString()} className="shrink-0 text-xs leading-5 text-faint tabular-nums">
          {relativeTime(row.ts, now)}
        </time>
      </span>
      {row.quote ? (
        <span className="truncate pl-6 text-xs text-muted" data-activity-quote>
          “{row.quote}”
        </span>
      ) : null}
      {/* A live change joined this row: it lights up once, keyed by that change so the next one lights it again. */}
      {row.live && row.events.length > 1 ? (
        <span key={row.events[0]!.seq} aria-hidden data-activity-flash className="activity-flash" style={{ animationDuration: `${FLASH_MS}ms` }} />
      ) : null}
    </>
  )

  const shared = { "data-activity-row": row.id, "data-activity-target": target.kind, "data-live": row.live ? "" : undefined }
  let content: ReactNode
  if (target.kind === "task" && task && task.number > 0) {
    content = (
      <Link
        to="/$projectKey/activity/$number"
        params={{ projectKey: project.key, number: String(task.number) }}
        search={search}
        data-task-key={task.key}
        data-current={task.number === openNumber ? "" : undefined}
        className={rowLook}
        {...shared}
      >
        {body}
      </Link>
    )
  } else if (target.kind === "document") {
    content = (
      <Link to="/$projectKey/pages/$slug" params={{ projectKey: project.key, slug: target.document.slug }} className={rowLook} {...shared}>
        {body}
      </Link>
    )
  } else if (target.kind === "milestone" && milestone) {
    content = (
      <Link to="/$projectKey/milestones/$milestoneId" params={{ projectKey: project.key, milestoneId: milestone.id }} className={rowLook} {...shared}>
        {body}
      </Link>
    )
  } else {
    content = (
      <div className={rowLook} {...shared}>
        {body}
      </div>
    )
  }

  // A row that arrives live opens up at the top, pushing the rest down, as cards settle on the board. The
  // first load and older pages appear as they are.
  return (
    <motion.li
      initial={row.live ? { height: 0, opacity: 0 } : false}
      animate={{ height: "auto", opacity: 1 }}
      transition={layoutTransition}
      className="overflow-hidden"
    >
      {content}
    </motion.li>
  )
}
