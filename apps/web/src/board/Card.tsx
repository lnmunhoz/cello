import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Task } from "@cello/contract/entities"
import { Chip } from "@cello/ui"
import { CalendarIcon, ChevronRightIcon, MilestoneIcon } from "lucide-react"
import type { ReactNode } from "react"
import { PriorityIcon } from "../components/PriorityIcon.tsx"
import { StatusIcon } from "../components/StatusIcon.tsx"
import { formatDue } from "../lib/format.ts"
import { CommentCount } from "../task/CommentCount.tsx"
import { ProvenanceLine } from "../task/Provenance.tsx"
import { useCardCreator, useCardLabels, useCardMilestone, useCardParent } from "./cardMilestone.ts"

/**
 * A card's look: the board's card, the copy an agent's waiting move leaves in its old slot, and the chat's docked
 * board (CEL-153).
 */
export const CARD = "group flex flex-col gap-1.5 rounded-lg border border-line bg-raised px-3 py-2.5 shadow-card"

/**
 * What a card shows: key and parent breadcrumb, status and title, then priority, due date, labels and
 * its milestone (CEL-113, unless Display hides it) (a row only when there is one of them), and who made it and
 * changed or commented on it last (CEL-5), with its comment count. `titleLink`: wraps the title, for a
 * card that is a container with its title as the link.
 */
export function CardBody({ task, board, titleLink }: { task: Task; board: BoardState; titleLink?: (title: string) => ReactNode }) {
  const status = board.statuses[task.statusId]
  const parentShown = useCardParent()
  const parent = parentShown && task.parentId ? board.tasks[task.parentId] : undefined
  const milestoneShown = useCardMilestone()
  const labelsShown = useCardLabels()
  const creatorShown = useCardCreator()
  return (
    <>
      <span className="flex min-w-0 items-center gap-1 text-xs text-muted">
        <span className="shrink-0 tabular-nums" data-card-key>
          {task.number > 0 ? task.key : "Creating…"}
        </span>
        {parent ? (
          <>
            <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
            <span className="truncate" data-card-parent title={`Sub-task of ${parent.key} ${parent.title}`}>
              {parent.title}
            </span>
          </>
        ) : null}
      </span>
      <span className="flex items-start gap-2">
        {status ? (
          <span className="pt-0.5">
            <StatusIcon category={status.category} color={status.color} />
          </span>
        ) : null}
        <span className="text-[13px] leading-snug font-medium text-ink" data-card-title>
          {titleLink ? titleLink(task.title) : task.title}
        </span>
      </span>
      <CardChips task={task} board={board} milestone={milestoneShown} labels={labelsShown} />
      <span className="flex min-w-0 items-center justify-between gap-2">
        {creatorShown ? <ProvenanceLine task={task} board={board} /> : <span />}
        <CommentCount task={task} />
      </span>
    </>
  )
}

/**
 * The card's chips, a row only when there is one: priority, due date, labels and its milestone (unless
 * `milestone` is false: Display hides it on cards).
 */
export function CardChips({ task, board, milestone: showMilestone = true, labels: showLabels = true }: { task: Task; board: BoardState; milestone?: boolean; labels?: boolean }) {
  const labels = !showLabels ? [] : task.labelIds.map((id) => board.labels[id]).filter((l) => l !== undefined && l.archivedAt === null)
  const milestone = showMilestone && task.milestoneId ? board.milestones[task.milestoneId] : undefined
  if (task.priority === 0 && task.dueDate === null && labels.length === 0 && milestone === undefined) return null
  return (
    <span className="flex flex-wrap items-center gap-1.5" data-card-chips>
      {task.priority !== 0 ? (
        <span className="flex h-5.5 items-center rounded-md border border-line px-1">
          <PriorityIcon priority={task.priority} />
        </span>
      ) : null}
      {task.dueDate ? <Chip icon={<CalendarIcon aria-hidden className="size-3" />}>{formatDue(task.dueDate)}</Chip> : null}
      {labels.map((l) => (
        <Chip key={l!.id} color={l!.color}>
          {l!.name}
        </Chip>
      ))}
      {milestone ? (
        <span data-card-milestone title={`Milestone ${milestone.name}${milestone.state === "closed" ? " (closed)" : ""}`}>
          <Chip icon={<MilestoneIcon aria-hidden className="size-3" />}>{milestone.name}</Chip>
        </span>
      ) : null}
    </span>
  )
}
