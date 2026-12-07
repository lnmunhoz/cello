// The docked chat panel (CEL-153): right edge of the main card on board pages, next to ViewerPanel.
// Resizable with ResizeHandle + useStoredWidth; handles off, checking, setup (signed-out, not-found,
// outdated, cannot-start), live conversation with threads, read-only/expired threads, and stopped bar.
import { documentBySlug } from "@cello/client/sync/documents"
import { projectsOf } from "@cello/client/sync/selectors"
import { formatTaskKey } from "@cello/domain/taskKey"
import { Button, ResizeHandle, type WidthRule } from "@cello/ui"
import { useAtomMount } from "@effect/atom-react"
import { useNavigate, useParams } from "@tanstack/react-router"
import { ArrowRightIcon, ChevronDownIcon, Maximize2Icon, PanelLeftIcon, PanelRightIcon, SquarePenIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useBoard, useWorkspaceId } from "../lib/hooks.ts"
import { useViewerItem } from "../viewer/store.ts"
import { viewerTaskOf } from "../viewer/viewer.ts"
import { chatAtom, chatCommand, useDesktopChat } from "./chatAtom.ts"
import { ChatComposer } from "./ChatComposer.tsx"
import { filesField, messageText, useChatFiles } from "./chatFiles.ts"
import { ChatMark } from "./ChatMark.tsx"
import {
  CheckingView,
  isChatInitialChecking,
  OffView,
  ReadOnlyBar,
  SETUP_STATUSES,
  SetupView,
  StoppedBar,
} from "./ChatStatusViews.tsx"
import { ChatThread } from "./ChatThread.tsx"
import { type PaneTarget, targetLabel, turnStep, turnTarget, type TurnWatch } from "./followChat.ts"
import {
  CHAT_SHORTCUT,
  chatTakesEscape,
  floatingFoldsOnEscape,
  otherSide,
  pageContextOf,
  retryPayload,
  setChatSide,
  syncPickedProject,
  type ChatSide,
} from "./panelState.ts"
import { panelThreadsAtom } from "./homeFlow.ts"
import { ThreadsMenu } from "./ThreadsMenu.tsx"
import { isNode } from "../lib/dom.ts"

const panelThreads = panelThreadsAtom(chatAtom, chatCommand)

export function ChatPanel({
  routeProjectKey,
  side,
  width,
  rule,
  onResize,
  slideIn,
  onSlid,
  onClose,
  floating = false,
}: {
  readonly routeProjectKey: string
  /** Which side of the board it sits on: its border and resize edge face the board. */
  readonly side: ChatSide
  /** Its width, kept by the project page, whose grid sizes its column within `rule`. */
  readonly width: number
  readonly rule: WidthRule
  readonly onResize: (width: number, persist: boolean) => void
  /** Opened by hand just now: slides in from its side once, then `onSlid`. */
  readonly slideIn: boolean
  readonly onSlid: () => void
  readonly onClose: () => void
  /** Settings → Labs (CEL-252): a card over the board, opened from its bar; closing folds it back to the bar. */
  readonly floating?: boolean
}) {
  const store = useDesktopChat()
  // Refresh threads when the panel opens or becomes ready.
  useAtomMount(panelThreads)
  const board = useBoard()
  const workspaceId = useWorkspaceId()
  const viewerItem = useViewerItem()
  const navigate = useNavigate()
  const params = useParams({ strict: false })
  const [draft, setDraft] = useState("")
  const [scrollTrigger, setScrollTrigger] = useState(0)
  // Default to the board page's project; reset only when the route's project key changes (case-insensitively).
  const [pickedState, setPickedState] = useState<{ readonly route: string; readonly key: string | null }>(() => ({
    route: routeProjectKey.toUpperCase(),
    key: routeProjectKey.toUpperCase(),
  }))
  const syncedPicked = syncPickedProject(pickedState, routeProjectKey)
  if (syncedPicked !== pickedState) setPickedState(syncedPicked)
  const projectKey = syncedPicked.key

  // Task open in ViewerPanel or docked TaskPanel, dismissible per open task.
  const viewerTask = viewerItem ? viewerTaskOf(viewerItem, location.origin) : null
  const routeTaskKey =
    params.projectKey && params.number && /^\d+$/.test(params.number)
      ? formatTaskKey(params.projectKey, Number(params.number))
      : null
  const activeTaskKey = viewerTask ? formatTaskKey(viewerTask.projectKey, viewerTask.number) : routeTaskKey
  const [dismissedTaskKey, setDismissedTaskKey] = useState<string | null>(null)
  if (dismissedTaskKey !== null && activeTaskKey !== dismissedTaskKey) {
    setDismissedTaskKey(null)
  }
  const sentTaskKey = activeTaskKey !== null && activeTaskKey !== dismissedTaskKey ? activeTaskKey : null

  const panelRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const files = useChatFiles(window.celloDesktop?.chat)

  const chat = store?.chat ?? null
  const pendingSend = store?.pendingSend ?? null
  const status = chat?.status.status ?? "stopped"
  const checking = store === null || store.checking
  const running = (chat?.running ?? false) || pendingSend !== null
  const isInitialChecking = isChatInitialChecking(store)
  const isUnavailable = status === "off" || SETUP_STATUSES.has(status) || isInitialChecking

  // Floating over the full board (CEL-254): the board stays where you put it, and what a turn made is offered as a
  // Go to pill. Several new tasks are on the board already.
  const turnNow: TurnWatch = { sessionId: chat?.sessionId ?? null, running }
  const [turnWatch, setTurnWatch] = useState<TurnWatch>(turnNow)
  const [made, setMade] = useState<PaneTarget | null>(null)
  if (turnWatch.sessionId !== turnNow.sessionId || turnWatch.running !== turnNow.running) {
    const ended = turnStep(turnWatch, turnNow) === "ended"
    setTurnWatch(turnNow)
    const target = ended && floating && chat ? turnTarget(chat.items) : null
    setMade(target?.kind === "tasks" ? null : target)
  }
  const goToMade = (target: PaneTarget) => {
    setMade(null)
    if (target.kind === "task") void navigate({ to: "/$projectKey/$number", params: { projectKey: target.projectKey, number: String(target.number) } })
    else if (target.kind === "doc") void navigate({ to: "/$projectKey/pages/$slug", params: { projectKey: target.projectKey, slug: target.slug } })
    else if (target.kind === "milestone") {
      const projectKey = board?.projects[board.milestones[target.id]?.projectId ?? ""]?.key
      if (projectKey) void navigate({ to: "/$projectKey/milestones/$milestoneId", params: { projectKey, milestoneId: target.id } })
    }
  }

  // Focus the composer when opening an empty ready thread or starting a new chat. An effect: focus is the DOM's, and
  // the composer's textarea exists only once this has rendered.
  const emptyLive = !isUnavailable && status === "ready" && chat?.mode === "live" && chat.items.length === 0 && pendingSend === null
  useEffect(() => {
    if (emptyLive) textareaRef.current?.focus({ preventScroll: true })
  }, [emptyLive, chat?.sessionId])

  // Opened by hand as a floating card: the composer takes the keys, so you type straight away. An effect: focus is the DOM's.
  useEffect(() => {
    if (floating && slideIn) textareaRef.current?.focus({ preventScroll: true })
  }, [floating, slideIn])

  // Floating and idle, Esc from inside the card folds it back to its bar (a running turn's Esc stops it instead).
  // Bubble phase, so an open menu inside it closes first. An effect: it listens on the window while it floats.
  useEffect(() => {
    if (!floating || running) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return
      if (!floatingFoldsOnEscape(isNode(e.target) ? e.target : null, panelRef.current, document)) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [floating, running, onClose])

  // Esc stops a running turn only when focus is inside the chat panel or on body with nothing else open.
  // Bubble phase so viewer, dialogs, popups, open rows, task panel and keyboard card moves always win first. An effect:
  // it listens on the window, for as long as a turn runs.
  useEffect(() => {
    if (!running) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return
      const target = isNode(e.target) ? e.target : null
      if (!chatTakesEscape(target, panelRef.current, document)) return
      e.preventDefault()
      e.stopPropagation()
      chatCommand({ kind: "stop" })
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [running])

  const projects = board && workspaceId ? projectsOf(board, workspaceId) : []
  const pickedProject = projectKey === null ? null : (projects.find((p) => p.key.toUpperCase() === projectKey.toUpperCase()) ?? null)

  // The milestone or doc page it's sent from (CEL-252), for the chat's project; dismissible per page, like the task.
  const routePage = pageContextOf(params, pickedProject?.key ?? null)
  const pageKey = routePage === null ? null : routePage.kind === "milestone" ? `milestone:${routePage.id}` : `doc:${routePage.slug}`
  const [dismissedPage, setDismissedPage] = useState<string | null>(null)
  if (dismissedPage !== null && pageKey !== dismissedPage) setDismissedPage(null)
  const pageName =
    routePage === null || pageKey === dismissedPage || !board || !pickedProject
      ? undefined
      : routePage.kind === "milestone"
        ? board.milestones[routePage.id]?.name
        : documentBySlug(board, pickedProject.id, routePage.slug)?.title
  const sentPage = pageName === undefined ? null : routePage

  const handleSend = () => {
    const text = messageText(draft, files.ids)
    if (!text || files.saving || !workspaceId || running || chat?.openCard !== null || status !== "ready") return
    const sent = chatCommand({
      kind: "send",
      text,
      workspaceId,
      projectKey: pickedProject?.key ?? null,
      taskKey: sentTaskKey,
      ...(sentPage ? { page: sentPage } : {}),
      ...filesField(files.ids),
    })
    if (!sent) return
    setDraft("")
    files.clear()
    setScrollTrigger((n) => n + 1)
  }

  const handleNewChat = (seed?: string) => {
    chatCommand(seed ? { kind: "newChat", seed } : { kind: "newChat" })
    textareaRef.current?.focus({ preventScroll: true })
  }

  const handlePickPrompt = (prompt: string) => {
    setDraft(prompt)
    const el = textareaRef.current
    if (el) {
      el.focus({ preventScroll: true })
      requestAnimationFrame(() => el.setSelectionRange(prompt.length, prompt.length))
    }
  }

  const retryCmd =
    chat && workspaceId
      ? retryPayload(store?.lastSend ?? null, chat.items, {
          workspaceId,
          projectKey: pickedProject?.key ?? null,
          taskKey: sentTaskKey,
        })
      : null

  const stopped = status === "stopped" && !checking
  const restarting = status === "stopped" && checking && !isInitialChecking
  const fullProjectKey = (pickedProject?.key ?? routeProjectKey).toUpperCase()
  const handleOpenFull = () => {
    if (chat?.sessionId) {
      void navigate({
        to: "/chat/$sessionId",
        params: { sessionId: chat.sessionId },
        search: { project: fullProjectKey },
      })
    } else {
      void navigate({ to: "/chat", search: { project: fullProjectKey } })
    }
  }

  return (
    <aside
      ref={panelRef}
      aria-label="Cello chat"
      data-side-panel="chat"
      data-chat-status={checking ? "checking" : status}
      data-chat-side={floating ? "floating" : side}
      data-slide-in={slideIn ? "" : undefined}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget && e.animationName.startsWith("chat-panel-in")) onSlid()
      }}
      className={
        floating
          ? "chat-panel-slide pointer-events-auto relative flex h-full max-h-144 w-full max-w-2xl min-h-0 flex-col overflow-clip rounded-xl border border-line-strong bg-surface shadow-pop"
          : `chat-panel-slide relative col-start-(--chat-column) row-span-full md:col-start-(--chat-column-wide) flex min-h-0 shrink-0 flex-col border-line bg-surface ${side === "left" ? "border-r" : "border-l"}`
      }
    >
      {floating ? null : (
        <ResizeHandle
          edge={side === "left" ? "right" : "left"}
          label="Resize chat"
          rule={rule}
          width={width}
          onResize={onResize}
        />
      )}

      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line pr-2 pl-3.5">
        <ChatMark size={16} />
        <h2 className="ml-0.5 shrink-0 text-[13px] font-semibold whitespace-nowrap text-ink">Cello chat</h2>
        {!isUnavailable && chat ? (
          <>
            <ThreadsMenu
              state={chat}
              onOpenMenu={() => chatCommand({ kind: "listThreads" })}
              onNewChat={() => handleNewChat()}
              onOpenThread={(sessionId) => chatCommand({ kind: "openThread", sessionId })}
              onRenameThread={(sessionId, title) => chatCommand({ kind: "renameThread", sessionId, title })}
              onDeleteThread={(sessionId) => chatCommand({ kind: "deleteThread", sessionId })}
              onAllThreads={() => void navigate({ to: "/chat", search: { project: fullProjectKey } })}
            />
            <Button variant="ghost" size="icon" aria-label="New chat" tooltip="New chat" onClick={() => handleNewChat()}>
              <SquarePenIcon className="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Open full" tooltip="Open full" onClick={handleOpenFull}>
              <Maximize2Icon className="size-3.5" />
            </Button>
            {floating ? null : <Button
              variant="ghost"
              size="icon"
              aria-label={`Move chat to the ${otherSide(side)}`}
              tooltip={`Move chat to the ${otherSide(side)}`}
              data-chat-move-side={otherSide(side)}
              onClick={() => setChatSide(otherSide(side))}
            >
              {side === "left" ? <PanelRightIcon className="size-3.5" /> : <PanelLeftIcon className="size-3.5" />}
            </Button>}
          </>
        ) : (
          <span className="flex-1" />
        )}
        {floating ? (
          <Button variant="ghost" size="icon" aria-label="Fold chat" tooltip="Fold to the bar" shortcut={CHAT_SHORTCUT} onClick={onClose}>
            <ChevronDownIcon className="size-3.5" />
          </Button>
        ) : (
          <Button variant="ghost" size="icon" aria-label="Close chat" tooltip="Close" onClick={onClose}>
            <XIcon className="size-3.5" />
          </Button>
        )}
      </header>

      {status === "off" ? (
        <OffView />
      ) : isInitialChecking ? (
        <CheckingView />
      ) : SETUP_STATUSES.has(status) && chat ? (
        <SetupView
          status={status}
          detail={chat.status.detail}
          claude={chat.status.claude}
          checkedAt={store?.checkedAt ?? null}
          checking={checking}
        />
      ) : chat ? (
        <>
          <ChatThread
            state={chat}
            pendingSend={pendingSend}
            projectName={pickedProject?.name ?? null}
            onPickPrompt={handlePickPrompt}
            onDecide={chatCommand}
            onRetryError={
              retryCmd
                ? () => {
                    if (chatCommand(retryCmd)) setScrollTrigger((n) => n + 1)
                  }
                : null
            }
            retryDisabled={status !== "ready" || running || chat.openCard !== null}
            scrollTrigger={scrollTrigger}
          />

          {stopped || restarting ? (
            <div className="shrink-0 px-3 pb-2">
              <StoppedBar restarting={restarting} childExited={chat.error?.error === "child-exited"} />
            </div>
          ) : null}

          {made !== null ? (
            <div className="flex shrink-0 justify-center px-3 pb-2" data-chat-follow-pill="">
              <Button variant="secondary" size="sm" onClick={() => goToMade(made)}>
                <span className="truncate">Go to {targetLabel(made)}</span>
                <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
              </Button>
            </div>
          ) : null}

          {chat.mode === "live" ? (
            <ChatComposer
              draft={draft}
              onDraftChange={setDraft}
              textareaRef={textareaRef}
              projects={projects}
              projectKey={projectKey}
              onProjectKeyChange={(key) => setPickedState({ route: routeProjectKey.toUpperCase(), key })}
              taskKey={sentTaskKey}
              onDismissTask={() => setDismissedTaskKey(activeTaskKey)}
              page={sentPage && pageName !== undefined ? { kind: sentPage.kind, label: pageName } : null}
              onDismissPage={() => setDismissedPage(pageKey)}
              running={running}
              cardOpen={chat.openCard !== null}
              approvalMode={chat.approvalMode}
              onApprovalModeChange={(mode) => chatCommand({ kind: "setApprovalMode", mode })}
              model={chat.model}
              effort={chat.effort}
              onModelChange={(model, effort) => chatCommand({ kind: "setModel", model, effort })}
              disabled={status !== "ready"}
              showHint={chat.items.length === 0 && !running && chat.error === null}
              files={files}
              onSend={handleSend}
              onStop={() => chatCommand({ kind: "stop" })}
            />
          ) : (
            <ReadOnlyBar
              expired={chat.mode === "expired"}
              disabled={status !== "ready"}
              onStartNew={() => handleNewChat(chat.sessionId ?? undefined)}
            />
          )}
        </>
      ) : null}
    </aside>
  )
}
