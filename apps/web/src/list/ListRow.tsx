import type { BoardState } from "@cello/client/sync/applyEvents"
import { labelsOf, parentOf } from "@cello/client/sync/list"
import type { Project, Task } from "@cello/contract/entities"
import { Chip, variants } from "@cello/ui"
import { Link } from "@tanstack/react-router"
import { CalendarIcon, ChevronRightIcon } from "lucide-react"
import type { KeyboardEvent, MouseEvent, ReactNode } from "react"
import { PriorityIcon } from "../components/PriorityIcon.tsx"
import { StatusIcon } from "../components/StatusIcon.tsx"
import { formatDue } from "../lib/format.ts"
import { CommentCount } from "../task/CommentCount.tsx"
import { RowCreated } from "../task/Provenance.tsx"
import { useCardCreator, useCardLabels, useCardParent } from "../board/cardMilestone.ts"

const MAX_LABELS = 3

const rowLook = variants(
  "relative flex scroll-mt-11 scroll-mb-2 items-center rounded-md text-[13px] outline-none hover:bg-hover focus-visible:bg-hover focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset data-current:bg-selected",
  // compact: the chat's docked list (CEL-153), a narrow pane beside the thread.
  { size: { md: "h-10 gap-2.5 px-2", compact: "h-8 gap-2 px-2" } },
  { size: "md" },
)

/** A plain click, which `onOpen` takes; one with a modifier or another button still follows the link. */
const plainClick = (e: MouseEvent): boolean => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey

export interface ListRowProps {
  readonly task: Task
  readonly board: BoardState
  readonly project: Project
  /** Width of the key column, in characters, so keys line up down the list. */
  readonly keyChars: number
  /** The task open in the panel. (The link also gets `aria-current="page"` from the router.) */
  readonly current: boolean
  /** The one row Tab lands on; the arrow keys move it. */
  readonly tabbable: boolean
  /** A milestone's page (CEL-132): the task opens beside that page instead of the Issues tab. `none` is No milestone's. */
  readonly milestoneId?: string
  /** Said after the title, such as "reopened after M3 closed" (CEL-132). */
  readonly note?: ReactNode
  readonly size?: "md" | "compact"
  /** Opens the task somewhere other than the board's panel, such as the chat's docked pane (CEL-153). */
  readonly onOpen?: () => void
  /** Tints the row in this color: the tasks the chat touched. */
  readonly tint?: string
  /** Stands in for the comments, labels, due date and creator at the end of the row. */
  readonly trailing?: ReactNode
  readonly onFocus?: () => void
  readonly onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
}

/**
 * One task in the list, after Linear's: priority, key, status, title › parent, comments, labels, due
 * date, and who created it.
 */
export function ListRow({
  task,
  board,
  project,
  keyChars,
  current,
  tabbable,
  milestoneId,
  note,
  size,
  onOpen,
  tint,
  trailing,
  onFocus,
  onKeyDown,
  ...data
}: ListRowProps & { readonly [attr: `data-${string}`]: string | undefined }) {
  const body = <RowBody task={task} board={board} keyChars={keyChars} note={note} trailing={trailing} />
  const style = tint === undefined ? undefined : { background: `color-mix(in srgb, ${tint} 9%, transparent)` }
  // A task still being created has no number to open yet.
  if (task.number === 0) {
    return (
      <div {...data} data-task-key={task.key} aria-busy="true" style={style} className={`${rowLook({ size })} opacity-60`}>
        {body}
      </div>
    )
  }
  const link = milestoneId === undefined
    ? { to: "/$projectKey/$number" as const, params: { projectKey: project.key, number: String(task.number) } }
    : { to: "/$projectKey/milestones/$milestoneId/$number" as const, params: { projectKey: project.key, milestoneId, number: String(task.number) } }
  return (
    <Link
      {...link}
      {...data}
      data-task-key={task.key}
      data-row-id={task.id}
      tabIndex={tabbable ? 0 : -1}
      data-current={current ? "" : undefined}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onClick={
        onOpen
          ? (e) => {
              if (!plainClick(e)) return
              e.preventDefault()
              onOpen()
            }
          : undefined
      }
      style={style}
      className={rowLook({ size })}
    >
      {body}
    </Link>
  )
}

function RowBody({
  task,
  board,
  keyChars,
  note,
  trailing,
}: {
  task: Task
  board: BoardState
  keyChars: number
  note: ReactNode
  trailing: ReactNode
}) {
  const status = board.statuses[task.statusId]
  const parent = useCardParent() ? parentOf(board, task) : undefined
  const labels = useCardLabels() ? labelsOf(board, task) : []
  const creatorShown = useCardCreator()
  return (
    <>
      <span className="flex w-3.5 shrink-0 justify-center">{task.priority > 0 ? <PriorityIcon priority={task.priority} /> : null}</span>
      <span className="shrink-0 text-xs whitespace-nowrap tabular-nums text-muted" style={{ minWidth: `${keyChars + 1}ch` }}>
        {task.key}
      </span>
      {status ? <StatusIcon category={status.category} color={status.color} /> : null}
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="min-w-0 truncate font-medium text-ink" data-row-title>
          {task.title}
        </span>
        {parent ? (
          <>
            <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
            <span className="min-w-0 shrink-[3] truncate text-muted">
              <span className="sr-only">Sub-task of </span>
              {parent.title}
            </span>
          </>
        ) : null}
        {note}
      </span>
      {trailing !== undefined ? (
        <span className="flex shrink-0 items-center gap-2">{trailing}</span>
      ) : (
        <RowMeta task={task} board={board} labels={labels} creator={creatorShown} />
      )}
    </>
  )
}

function RowMeta({ task, board, labels, creator }: { task: Task; board: BoardState; labels: ReturnType<typeof labelsOf>; creator: boolean }) {
  return (
    <>
      <span className="flex shrink-0 items-center gap-1.5">
        <CommentCount task={task} />
        {labels.slice(0, MAX_LABELS).map((l) => (
          <Chip key={l.id} color={l.color}>
            {l.name}
          </Chip>
        ))}
        {labels.length > MAX_LABELS ? <Chip>+{labels.length - MAX_LABELS}</Chip> : null}
        {task.dueDate ? (
          <Chip icon={<CalendarIcon aria-hidden className="size-3" />}>
            <span className="sr-only">Due </span>
            {formatDue(task.dueDate)}
          </Chip>
        ) : null}
      </span>
      {creator ? <RowCreated task={task} board={board} /> : null}
    </>
  )
}
