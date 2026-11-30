// A project's Activity tab (CEL-45): what happened to its tasks, docs, milestones and columns, newest first,
// under day headers. For "what happened while I was away": one quiet line per change, with one actor's
// quick run of changes to a task folded into one row (packages/client/src/activity.ts). New changes arrive
// live at the top; older ones load as you scroll. `?source=` keeps the filter; a task opens beside the feed.
import { type ActivityFeed, activityRows } from "@cello/client/activity"
import type { ActivityQuery } from "@cello/client/atoms"
import type { BoardState } from "@cello/client/sync/applyEvents"
import { projectByKey } from "@cello/client/sync/selectors"
import type { Project } from "@cello/contract/entities"
import { byDay } from "@cello/domain/day"
import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { useNavigate, useParams, useSearch } from "@tanstack/react-router"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import { MotionConfig } from "motion/react"
import { useEffect, useRef, useState } from "react"
import { Centered } from "../app/Home.tsx"
import { Button } from "../components/ui/Button.tsx"
import { Select } from "../components/ui/Select.tsx"
import { activityFamily, activityPageFamily } from "../lib/cello.ts"
import { useBoard } from "../lib/hooks.ts"
import { useNow } from "../lib/useNow.ts"
import { useTaskPlacement } from "../task/TaskPanel.tsx"
import { behindTask, type TaskPlacement } from "../task/view.ts"
import { ActivityRow } from "./ActivityRow.tsx"
import { olderFamily } from "./older.ts"
import { ALL, type ActivitySearch, sourceLabel, sourceOptions } from "./source.ts"

/** How far below the screen, in px, the end of the feed starts loading the next page. */
const LOAD_AHEAD = 600

export function ActivityPage() {
  const { projectKey, number } = useParams({ strict: false }) as { projectKey: string; number?: string }
  const { source } = useSearch({ strict: false }) as ActivitySearch
  const board = useBoard()
  const project = board ? projectByKey(board, projectKey) : undefined
  const placement = useTaskPlacement(number !== undefined)
  if (!board || !project) return <Centered>Loading…</Centered>
  const openNumber = number !== undefined && /^\d+$/.test(number) ? Number(number) : undefined
  return <Activity key={project.id} board={board} project={project} source={source} openNumber={openNumber} placement={placement} />
}

/**
 * One project's tab. The header stays mounted when the Source changes, so the filter keeps its focus and
 * its choices; the log under it starts over, at the top.
 */
function Activity({ board, project, source, openNumber, placement }: {
  board: BoardState
  project: Project
  source: string | undefined
  openNumber: number | undefined
  placement: TaskPlacement
}) {
  // All leaves `source` out: the feed's atoms are keyed by the query, and `undefined` is another key.
  const query: ActivityQuery = source === undefined ? { project: project.key } : { project: project.key, source }
  const result = useAtomValue(activityFamily(query))
  const retry = useAtomRefresh(activityFamily(query))
  const feed = AsyncResult.isSuccess(result) ? result.value : null
  // The filter's choices while another source's feed loads: the last feed's.
  const [actorIds, setActorIds] = useState<ReadonlyArray<string>>([])
  if (feed && feed.actorIds !== actorIds) setActorIds(feed.actorIds)
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [source])
  return (
    <div ref={scroller} role="region" aria-label="Activity" data-activity-page className={`min-h-0 flex-1 overflow-y-auto px-6 py-6 ${behindTask(placement)}`}>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        <Header board={board} project={project} source={source} actorIds={feed?.actorIds ?? actorIds} />
        {feed ? (
          <Log key={`${project.id}:${source ?? ALL}`} board={board} project={project} query={query} feed={feed} source={source} openNumber={openNumber} placement={placement} />
        ) : AsyncResult.isFailure(result) ? (
          <Problem text="Couldn’t load the activity." onRetry={retry} />
        ) : (
          <p className="px-2 py-4 text-[13px] text-muted">Loading activity…</p>
        )}
      </div>
    </div>
  )
}

function Header({ board, project, source, actorIds }: { board: BoardState; project: Project; source: string | undefined; actorIds: ReadonlyArray<string> }) {
  const navigate = useNavigate()
  return (
    <header className="flex items-start gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h1 className="text-[22px] font-semibold tracking-tight">Activity</h1>
        <p className="text-[13px] text-muted">What happened in {project.name}, newest first.</p>
      </div>
      <span className="mt-1 shrink-0">
        <Select
          variant="chip"
          label="Source"
          value={source ?? ALL}
          options={sourceOptions(board, actorIds, source)}
          display={
            <>
              <span className="text-faint">Source</span>
              <span className="truncate text-ink">{sourceLabel(source)}</span>
            </>
          }
          onValueChange={(value) => {
            if (value === null) return
            void navigate({ to: ".", search: (prev) => ({ ...prev, source: value === ALL ? undefined : value }), replace: true })
          }}
        />
      </span>
    </header>
  )
}

function Log({ board, project, query, feed, source, openNumber, placement }: {
  board: BoardState
  project: Project
  query: ActivityQuery
  feed: ActivityFeed
  source: string | undefined
  openNumber: number | undefined
  /** Hidden behind the task or the viewer, the end has no box; shown again, it decides again. */
  placement: TaskPlacement
}) {
  const now = useNow()
  // How many pages after page one to show. A fresh snapshot reloads page one with another `next`, which
  // starts the older pages over.
  const [paging, setPaging] = useState({ from: feed.next, pages: 0 })
  const pages = paging.from === feed.next ? paging.pages : 0
  const older = useAtomValue(olderFamily({ query, from: feed.next ?? 0, pages: feed.next === null ? 0 : pages }))
  const next = pages === 0 ? feed.next : older.next

  // The end of the feed in view (or nearly): load the next page, and keep loading while it stays in view,
  // since merging can make a page of 50 changes only a few rows.
  const end = useRef<HTMLDivElement>(null)
  const [atEnd, setAtEnd] = useState(false)
  useEffect(() => {
    const el = end.current
    if (!el) return
    // The page scrolls, not the window: with it as the root, `rootMargin` looks ahead below it.
    const observer = new IntersectionObserver((entries) => setAtEnd(entries.at(-1)?.isIntersecting ?? false), {
      root: scroller(el),
      rootMargin: `0px 0px ${LOAD_AHEAD}px 0px`,
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // The observer reports after layout, so right after a page renders `atEnd` can still be the old answer:
  // the end's own position decides.
  useEffect(() => {
    const el = end.current
    const box = el?.getBoundingClientRect()
    const bottom = (el && scroller(el)?.getBoundingClientRect().bottom) ?? window.innerHeight
    const near = box !== undefined && box.height > 0 && box.top < bottom + LOAD_AHEAD
    if (atEnd && near && next !== null && !older.loading && !older.failed) setPaging({ from: feed.next, pages: pages + 1 })
  }, [atEnd, next, older.loading, older.failed, feed.next, pages, placement])

  const rows = activityRows([...feed.events, ...older.events], board, feed.live)
  const search: ActivitySearch = source ? { source } : {}
  const done = next === null
  const label = sourceLabel(source)

  return (
    <MotionConfig reducedMotion="user">
      {rows.length === 0 && done ? (
        <p data-activity-empty className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">
          {source === undefined ? "Nothing has happened in this project yet." : `Nothing from ${label} yet.`}
        </p>
      ) : null}
      <div className="flex flex-col gap-4">
        {byDay(rows, (r) => r.ts, now).map(({ day, items }) => (
          <section key={day} aria-label={day} data-activity-day={day} className="flex flex-col gap-1">
            <h2 className="px-2 text-xs font-medium text-muted">
              {day}
            </h2>
            <ul className="flex flex-col">
              {items.map((row) => (
                <ActivityRow key={row.id} row={row} board={board} project={project} now={now} openNumber={openNumber} search={search} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div ref={end} data-activity-end className="px-2 pb-2 text-xs text-faint">
        {older.failed && older.next !== null ? (
          <OlderProblem query={query} before={older.next} />
        ) : done ? (
          rows.length > 0 ? <p data-activity-first>{source === undefined ? "That’s the project’s first change." : `That’s the first change from ${label}.`}</p> : null
        ) : (
          <p aria-live="polite">Loading older changes…</p>
        )}
      </div>
    </MotionConfig>
  )
}

/** The Activity page's scrolling box, the observer's root. */
const scroller = (el: Element) => el.closest("[data-activity-page]")

/** An older page failed: Try again reads it again. Mounted only then, so it never fetches a page early. */
function OlderProblem({ query, before }: { query: ActivityQuery; before: number }) {
  const retry = useAtomRefresh(activityPageFamily({ ...query, before }))
  return <Problem text="Couldn’t load older changes." onRetry={retry} />
}

function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 px-2 py-2 text-[13px] text-muted">
      <span>{text}</span>
      <Button size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}
