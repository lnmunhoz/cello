// The board pane docked on the right of a centered chat thread (CEL-153, slice 6):
// grouped list by default (with a Board / List switch), tasks the chat touched tinted teal,
// hidden columns holding touched tasks opened in natural order (and marked "hidden on the board"),
// pending moves from an open approval card previewed inline, and clicking any task opens it in place.
import type { BoardState } from "@cello/client/sync/applyEvents"
import { listGroups } from "@cello/client/sync/list"
import { boardColumns, comparePosition } from "@cello/client/sync/selectors"
import type { Project } from "@cello/contract/entities"
import { formatTaskKey } from "@cello/domain/taskKey"
import { Button, Chip, Collapsible, CollapsiblePanel, ProjectDot, ResizeHandle, SegmentedControl, SegmentedControlItem, widthLimits } from "@cello/ui"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  EyeOffIcon,
  KanbanIcon,
  ListIcon,
  PanelLeftCloseIcon,
  PanelRightCloseIcon,
  SquareArrowOutUpRightIcon,
  XIcon,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { CARD, CardBody } from "../board/Card.tsx"
import { readUnfolded, unfoldedKey } from "../board/unfolded.ts"
import { LinkButton } from "../components/LinkButton.tsx"
import { StatusIcon } from "../components/StatusIcon.tsx"
import { popupTakesEscape } from "../lib/escape.ts"
import { relativeTime } from "../lib/format.ts"
import { useKeyedTask } from "../lib/hooks.ts"
import { readStored, writeStored } from "../lib/storage.ts"
import { useNow } from "../lib/useNow.ts"
import { useStoredWidth } from "../lib/useStoredWidth.ts"
import { GroupHeading } from "../list/GroupHeading.tsx"
import { ListRow } from "../list/ListRow.tsx"
import { isCollapsed, keyChars } from "../list/rows.ts"
import { TaskInViewer } from "../task/TaskPanel.tsx"
import { CHAT_COLOR } from "./ChatMark.tsx"
import type { ChatSide } from "./panelState.ts"
import {
  DOCKED_VIEW_KEY,
  DOCKED_WIDTH,
  DOCKED_WIDTH_KEY,
  dockedFolds,
  hiddenTouchedSummary,
  holdsTouched,
  readDockedView,
  writeDockedView,
  type DockedBoardView,
  type TouchedTask,
} from "./chatHomeState.ts"

export interface DockedTaskRef {
  readonly projectKey: string
  readonly number: number
}

export function DockedBoard({
  board,
  workspaceId,
  sessionId,
  chatSide,
  project,
  touchedTasks,
  pendingColumns,
  openTask,
  onOpenTask,
  onCloseTask,
  onHide,
}: {
  readonly board: BoardState
  readonly workspaceId: string
  /** The thread beside it: the groups you fold are this thread's, so another thread's touched tasks still open. */
  readonly sessionId: string
  /** The chat's side: the board sits on the other one, its border and resize edge facing the chat. */
  readonly chatSide: ChatSide
  readonly project: Project
  readonly touchedTasks: ReadonlyMap<string, TouchedTask>
  readonly pendingColumns: ReadonlyMap<string, string>
  readonly openTask: DockedTaskRef | null
  readonly onOpenTask: (task: DockedTaskRef) => void
  readonly onCloseTask: () => void
  readonly onHide: () => void
}) {
  const [width, resize] = useStoredWidth(DOCKED_WIDTH_KEY, DOCKED_WIDTH)
  const [view, setViewState] = useState<DockedBoardView>(() => readDockedView(readStored(DOCKED_VIEW_KEY)))
  const [chosenGroups, setChosenGroups] = useState<Readonly<Record<string, boolean>>>({})
  // The hidden columns shown here are the board's own (unfolded.ts): showing one here shows it on the board too.
  const [unfoldedHidden, setUnfoldedState] = useState<ReadonlyArray<string>>(() =>
    readUnfolded(readStored(unfoldedKey(project.key))),
  )
  const setUnfolded = (next: ReadonlyArray<string>) => {
    setUnfoldedState(next)
    writeStored(unfoldedKey(project.key), JSON.stringify(next))
  }
  const [shownFor, setShownFor] = useState({ sessionId, projectKey: project.key })
  if (shownFor.sessionId !== sessionId || shownFor.projectKey !== project.key) {
    setShownFor({ sessionId, projectKey: project.key })
    setChosenGroups({})
    if (shownFor.projectKey !== project.key) setUnfoldedState(readUnfolded(readStored(unfoldedKey(project.key))))
  }

  const setView = (next: DockedBoardView) => {
    setViewState(next)
    writeStored(DOCKED_VIEW_KEY, writeDockedView(next))
  }

  const asideRef = useRef<HTMLElement>(null)

  // Esc while reading a task inside the docked board returns to the docked list/board.
  useEffect(() => {
    if (openTask === null) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return
      // oxlint-disable-next-line @nkzw/no-instanceof -- a DOM node in the page's own realm, where instanceof is the check
      const target = e.target instanceof HTMLElement ? e.target : null
      if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "")) return
      if (popupTakesEscape(document)) return
      if (target !== null && asideRef.current && !asideRef.current.contains(target) && target !== document.body) return
      e.preventDefault()
      e.stopPropagation()
      onCloseTask()
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [openTask, onCloseTask])

  return (
    <aside
      ref={asideRef}
      aria-label={openTask ? `${formatTaskKey(openTask.projectKey, openTask.number)} details` : `${project.name} board`}
      data-chat-docked-board=""
      data-docked-project={project.key}
      data-docked-view={openTask ? "task" : view}
      style={{ width, ...widthLimits(DOCKED_WIDTH) }}
      data-chat-side={chatSide}
      className={`relative flex min-h-0 shrink-0 flex-col border-line bg-surface ${chatSide === "left" ? "border-l" : "border-r"}`}
    >
      <ResizeHandle
        edge={chatSide === "left" ? "left" : "right"}
        label="Resize board"
        rule={DOCKED_WIDTH}
        width={width}
        onResize={resize}
      />

      {openTask ? (
        <DockedTaskPane task={openTask} projectName={project.name} onClose={onCloseTask} />
      ) : (
        <>
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line pr-2 pl-3.5">
            <ProjectDot color={project.color} />
            <h2 className="min-w-0 truncate text-[13px] font-medium text-ink">{project.name}</h2>
            <SegmentedControl
              size="sm"
              fit="content"
              aria-label="Docked board view"
              value={view}
              onValueChange={(value) => {
                if (value === "board" || value === "list") setView(value)
              }}
            >
              <SegmentedControlItem value="board">
                <KanbanIcon aria-hidden className="size-3" />
                Board
              </SegmentedControlItem>
              <SegmentedControlItem value="list">
                <ListIcon aria-hidden className="size-3" />
                List
              </SegmentedControlItem>
            </SegmentedControl>
            <span className="flex-1" />
            <LinkButton
              to="/$projectKey/issues"
              params={{ projectKey: project.key }}
              variant="ghost"
              size="icon"
              aria-label={`Open ${project.name} board`}
            >
              <ArrowUpRightIcon className="size-3.5" />
            </LinkButton>
            <Button variant="ghost" size="icon" aria-label="Hide board" tooltip="Hide board" onClick={onHide}>
              {/* Folds toward the board's own edge: the right one when the chat is on the left. */}
              {chatSide === "left" ? <PanelRightCloseIcon className="size-3.5" /> : <PanelLeftCloseIcon className="size-3.5" />}
            </Button>
          </header>

          {view === "list" ? (
            <DockedGroupedList
              board={board}
              workspaceId={workspaceId}
              project={project}
              touchedTasks={touchedTasks}
              pendingColumns={pendingColumns}
              chosen={chosenGroups}
              onToggleGroup={(statusId, folded) => setChosenGroups((prev) => ({ ...prev, [statusId]: !folded }))}
              onOpenTask={onOpenTask}
            />
          ) : (
            <DockedColumnsBoard
              board={board}
              workspaceId={workspaceId}
              project={project}
              touchedTasks={touchedTasks}
              pendingColumns={pendingColumns}
              unfoldedHidden={unfoldedHidden}
              onUnfoldHidden={(statusId) => {
                if (!unfoldedHidden.includes(statusId)) setUnfolded([...unfoldedHidden, statusId])
              }}
              onFoldHidden={(statusId) => setUnfolded(unfoldedHidden.filter((id) => id !== statusId))}
              onOpenTask={onOpenTask}
            />
          )}
        </>
      )}
    </aside>
  )
}

function DockedTaskPane({
  task,
  projectName,
  onClose,
}: {
  readonly task: DockedTaskRef
  readonly projectName: string
  readonly onClose: () => void
}) {
  const key = formatTaskKey(task.projectKey, task.number)
  const found = useKeyedTask(key)
  return (
    <div data-chat-docked-task={key} className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line pr-2 pl-2.5">
        <Button
          variant="ghost"
          size="iconMd"
          aria-label={`Back to ${projectName}`}
          tooltip={`Back to ${projectName}`}
          onClick={onClose}
        >
          <ArrowLeftIcon className="size-4" />
        </Button>
        <h2
          className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] font-medium"
          title={found ? `${key} · ${found.task.title}` : key}
        >
          {found?.status ? <StatusIcon category={found.status.category} color={found.status.color} /> : null}
          <span className="shrink-0 text-muted tabular-nums">{key}</span>
          {found ? <span className="min-w-0 truncate text-ink">{found.task.title}</span> : null}
        </h2>
        <LinkButton
          to="/$projectKey/$number"
          params={{ projectKey: task.projectKey, number: String(task.number) }}
          variant="ghost"
          size="iconMd"
          aria-label="Open in board"
        >
          <SquareArrowOutUpRightIcon className="size-4" />
        </LinkButton>
        <Button variant="ghost" size="iconMd" aria-label="Close task" tooltip="Close" onClick={onClose}>
          <XIcon className="size-4" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <TaskInViewer projectKey={task.projectKey} number={task.number} />
      </div>
    </div>
  )
}

function DockedGroupedList({
  board,
  workspaceId,
  project,
  touchedTasks,
  pendingColumns,
  chosen,
  onToggleGroup,
  onOpenTask,
}: {
  readonly board: BoardState
  readonly workspaceId: string
  readonly project: Project
  readonly touchedTasks: ReadonlyMap<string, TouchedTask>
  readonly pendingColumns: ReadonlyMap<string, string>
  readonly chosen: Readonly<Record<string, boolean>>
  readonly onToggleGroup: (statusId: string, folded: boolean) => void
  readonly onOpenTask: (task: DockedTaskRef) => void
}) {
  const now = useNow()
  const touchedKeys = new Set(touchedTasks.keys())
  const groups = listGroups(board, workspaceId, project.id, { inPlace: (g) => holdsTouched(g, touchedKeys) })
  const folds = dockedFolds(groups, chosen, touchedKeys)
  const chars = keyChars(groups)

  return (
    <div
      data-docked-list=""
      role="region"
      aria-label={`${project.name} list`}
      className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
    >
      {groups.map((group) => {
        const { status, tasks } = group
        const folded = isCollapsed(group, folds, null)
        return (
          <section
            key={status.id}
            data-docked-group={status.name}
            data-folded={folded ? "true" : "false"}
            aria-labelledby={`group-${status.id}`}
            className="pb-1.5"
          >
            <Collapsible open={!folded} onOpenChange={() => onToggleGroup(status.id, folded)}>
              <GroupHeading status={status} count={tasks.length}>
                {status.hidden ? <Chip size="sm">hidden on the board</Chip> : null}
              </GroupHeading>
              <CollapsiblePanel>
                {tasks.length === 0 ? null : (
                  <ul className="flex flex-col gap-0.5 pt-1">
                    {tasks.map((task) => {
                      const keyUpper = task.key.toUpperCase()
                      const touched = touchedTasks.get(keyUpper)
                      const pendingTarget = pendingColumns.get(keyUpper)
                      return (
                        <li key={task.id}>
                          <ListRow
                            task={task}
                            board={board}
                            project={project}
                            keyChars={chars}
                            current={false}
                            tabbable
                            size="compact"
                            tint={touched ? CHAT_COLOR : undefined}
                            data-chat-touched={touched ? "" : undefined}
                            data-chat-pending={pendingTarget}
                            onOpen={() => onOpenTask({ projectKey: project.key, number: task.number })}
                            trailing={
                              touched || pendingTarget ? (
                                <>
                                  {touched ? (
                                    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted tabular-nums">
                                      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: CHAT_COLOR }} />
                                      {touched.action} {relativeTime(task.updatedAt, now)}
                                    </span>
                                  ) : null}
                                  {pendingTarget ? (
                                    <span className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap text-accent">
                                      <ArrowRightIcon aria-hidden className="size-3" />
                                      {pendingTarget}
                                    </span>
                                  ) : null}
                                </>
                              ) : null
                            }
                          />
                        </li>
                      )
                    })}
                  </ul>
                )}
              </CollapsiblePanel>
            </Collapsible>
          </section>
        )
      })}
    </div>
  )
}

function DockedColumnsBoard({
  board,
  workspaceId,
  project,
  touchedTasks,
  pendingColumns,
  unfoldedHidden,
  onUnfoldHidden,
  onFoldHidden,
  onOpenTask,
}: {
  readonly board: BoardState
  readonly workspaceId: string
  readonly project: Project
  readonly touchedTasks: ReadonlyMap<string, TouchedTask>
  readonly pendingColumns: ReadonlyMap<string, string>
  readonly unfoldedHidden: ReadonlyArray<string>
  readonly onUnfoldHidden: (statusId: string) => void
  readonly onFoldHidden: (statusId: string) => void
  readonly onOpenTask: (task: DockedTaskRef) => void
}) {
  const touchedKeys = new Set(touchedTasks.keys())
  const columns = boardColumns(board, workspaceId, project.id)
  const hiddenNotes = hiddenTouchedSummary(board, workspaceId, project.id, touchedKeys).filter(
    (entry) => !unfoldedHidden.includes(entry.status.id),
  )
  // In the board's column order: a hidden column shown here sits where it would if it weren't hidden.
  const shown = [...columns.visible, ...columns.hidden.filter((s) => unfoldedHidden.includes(s.id))].sort(comparePosition)

  return (
    <div data-docked-columns="" className="flex min-h-0 flex-1 flex-col">
      {hiddenNotes.length > 0 ? (
        <div className="flex shrink-0 flex-col gap-1.5 px-3 pt-2.5">
          {hiddenNotes.map(({ status, total, touched }) => (
            <div
              key={status.id}
              data-docked-hidden-note={status.name}
              className="flex items-center gap-2 rounded-lg border border-dashed border-line-strong py-1.5 pr-1.5 pl-2.5 text-xs text-muted"
            >
              <EyeOffIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                <strong className="font-medium text-ink">{status.name}</strong> is hidden on this board · {total}{" "}
                {total === 1 ? "task" : "tasks"}, {touched} touched by this chat
              </span>
              <Button variant="ghost" size="sm" onClick={() => onUnfoldHidden(status.id)}>
                Show here
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 items-start gap-2.5 overflow-x-auto overscroll-x-contain px-3 py-2.5">
        {shown.map((status) => {
          const tasks = columns.tasks[status.id] ?? []
          return (
            <section
              key={status.id}
              data-docked-column={status.name}
              aria-label={status.name}
              className="flex max-h-full w-[248px] shrink-0 flex-col rounded-lg bg-sunken"
            >
              <header className="flex h-9 shrink-0 items-center gap-2 px-2.5 text-[13px] font-medium text-ink">
                <StatusIcon category={status.category} color={status.color} />
                <span className="min-w-0 truncate">{status.name}</span>
                <span className="text-xs font-normal text-muted tabular-nums">{tasks.length}</span>
                {status.hidden ? (
                  <span className="ml-auto flex items-center gap-1">
                    <Chip size="sm">hidden</Chip>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Hide ${status.name}`}
                      tooltip={`Hide ${status.name}`}
                      onClick={() => onFoldHidden(status.id)}
                    >
                      <XIcon className="size-3" />
                    </Button>
                  </span>
                ) : null}
              </header>
              <div className="flex min-h-12 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5">
                {tasks.map((task) => {
                  const keyUpper = task.key.toUpperCase()
                  const touched = touchedTasks.get(keyUpper)
                  const pendingTarget = pendingColumns.get(keyUpper)
                  return (
                    <button
                      key={task.id}
                      type="button"
                      data-docked-card={task.key}
                      data-chat-touched={touched ? "" : undefined}
                      data-chat-pending={pendingTarget ?? undefined}
                      onClick={() => {
                        if (task.number > 0) onOpenTask({ projectKey: project.key, number: task.number })
                      }}
                      style={
                        touched
                          ? {
                              background: `color-mix(in srgb, ${CHAT_COLOR} 9%, var(--raised))`,
                              // A pending move's dashed accent border says more than the tint's.
                              ...(pendingTarget ? {} : { borderColor: `color-mix(in srgb, ${CHAT_COLOR} 45%, var(--line))` }),
                            }
                          : undefined
                      }
                      className={`${CARD} relative w-full text-left outline-none transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-ring data-chat-pending:border-dashed data-chat-pending:border-accent/60`}
                    >
                      {pendingTarget ? (
                        <span className="pointer-events-none absolute top-2 right-2.5 inline-flex items-center gap-0.5 rounded bg-raised pl-1 text-[11px] font-medium whitespace-nowrap text-accent">
                          <ArrowRightIcon aria-hidden className="size-3" />
                          {pendingTarget}
                        </span>
                      ) : null}
                      <CardBody task={task} board={board} />
                    </button>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
