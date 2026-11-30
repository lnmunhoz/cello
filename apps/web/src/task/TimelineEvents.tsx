// The one-line events between a task's comments (CEL-160): a status move and the release that took it live.
// `TimelineLineRow` is one line, `TimelineFoldRow` a run of them folded into one row that opens and closes.
// The pure side (what lines there are, how a run folds, the words) is @cello/client/timeline.
import type { BoardState } from "@cello/client/sync/applyEvents"
import { foldText, timelineLineText, type TimelineFold, type TimelineLine } from "@cello/client/timeline"
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon, CircleDotIcon, PackageIcon } from "lucide-react"
import { Fragment, type ReactNode, useState } from "react"
import { Button } from "../components/ui/Button.tsx"
import { relativeTime } from "../lib/format.ts"

/** The release's green, the one the board used for merged work. */
const RELEASE_GREEN = "#10B981"

/** Who moved it, for the hover: the name the change was stored with. */
const lineTitle = (board: BoardState, line: TimelineLine): string | undefined =>
  line.kind === "status" ? board.actors[line.actorId]?.name : undefined

/** One line: its icon, its words, and when it happened. A move's doer is in the hover. */
export function TimelineLineRow({ board, line }: { board: BoardState; line: TimelineLine }) {
  return (
    <li
      data-timeline-line={line.kind}
      data-timeline-id={line.id}
      title={lineTitle(board, line)}
      className="flex min-w-0 items-center gap-2 px-3 text-xs leading-5 text-muted"
    >
      <LineBody line={line} />
      <span className="shrink-0 text-faint">{relativeTime(line.ts)}</span>
    </li>
  )
}

function Slot({ children }: { children: ReactNode }) {
  return <span className="flex size-4 shrink-0 items-center justify-center">{children}</span>
}

function LineBody({ line }: { line: TimelineLine }) {
  switch (line.kind) {
    case "status":
      return (
        <>
          <Slot>
            <CircleDotIcon aria-hidden className="size-3 text-faint" />
          </Slot>
          <span className="min-w-0 truncate">
            {line.from} → {line.to}
            {line.fromDeleted ? <span className="text-faint"> · {line.from} was deleted</span> : null}
          </span>
        </>
      )
    case "release":
      return (
        <>
          <Slot>
            <PackageIcon aria-hidden className="size-3" style={{ color: RELEASE_GREEN }} />
          </Slot>
          <Link to="/builds" className="min-w-0 truncate font-medium text-ink hover:underline">
            {timelineLineText(line)}
          </Link>
        </>
      )
  }
}

/** A run of lines folded into one row: "3 earlier · show", then its newest line. Open, every line is listed in order, and the row says "hide". */
export function TimelineFoldRow({ board, fold }: { board: BoardState; fold: TimelineFold }) {
  const [open, setOpen] = useState(false)
  return (
    <Fragment>
      <li data-timeline-fold={fold.id} data-open={open ? "" : undefined} className="flex items-center px-1.5">
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRightIcon aria-hidden className={`size-3 ${open ? "rotate-90" : ""}`} />
          {open ? "Hide" : `${foldText(fold)} · show`}
        </Button>
      </li>
      {(open ? fold.lines : [fold.newest]).map((line) => (
        <TimelineLineRow key={line.id} board={board} line={line} />
      ))}
    </Fragment>
  )
}
