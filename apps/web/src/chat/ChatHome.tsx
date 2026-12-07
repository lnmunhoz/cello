// Chat home (`/chat`) and centered chat thread (`/chat/$sessionId`) (CEL-153, slice 6).
// One mounted page over the shared desktop chat atom, so moving between home, centered thread,
// and the docked side panel keeps the exact same live thread without starting a second query.
import { documentBySlug } from "@cello/client/sync/documents"
import { projectsOf } from "@cello/client/sync/selectors"
import { type ChatPage, isSessionId } from "@cello/domain/chat"
import { formatTaskKey } from "@cello/domain/taskKey"
import { Button } from "@cello/ui"
import { useAtomValue } from "@effect/atom-react"
import { Link, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router"
import {
  ArrowRightLeftIcon,
  ChevronRightIcon,
  ListIcon,
  PanelLeftIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PanelRightOpenIcon,
  PlusIcon,
  SquarePenIcon,
} from "lucide-react"
import { useContext, useEffect, useRef, useState } from "react"
import { ChatDockedContext } from "../app/AppShell.tsx"
import { SidebarContext } from "../app/Sidebar.tsx"
import { LinkButton } from "../components/LinkButton.tsx"
import { useBoard, useWorkspaceId } from "../lib/hooks.ts"
import { useStored, writeStored } from "../lib/storage.ts"
import { useNow } from "../lib/useNow.ts"
import { TaskOpenContext } from "../task/TaskKey.tsx"
import { closeViewer, useViewerItem } from "../viewer/store.ts"
import { chatAtom, chatCommand, hasDesktopChat, useDesktopChat } from "./chatAtom.ts"
import { ChatComposer } from "./ChatComposer.tsx"
import { useChatFiles } from "./chatFiles.ts"
import { ChatMark } from "./ChatMark.tsx"
import {
  CheckingView,
  ErrorNotice,
  isChatInitialChecking,
  OffView,
  ReadOnlyBar,
  SETUP_STATUSES,
  SetupView,
  StoppedBar,
} from "./ChatStatusViews.tsx"
import { ChatThread } from "./ChatThread.tsx"
import {
  committedWriteCount,
  latestWriteRef,
  pendingColumnTargetsOf,
  resolveDockedProject,
  syncDockedProject,
  syncTouched,
  UNTOUCHED,
  type ChatRouteSearch,
  type TouchedCache,
  type DockedProjectState,
} from "./chatHomeState.ts"
import { DockedBoard, type DockedFlash, type DockedOpen, type DockedTaskRef } from "./DockedBoard.tsx"
import { FOLLOW_CHAT_KEY, followDecision, type PaneTarget, readFollowChat, targetLabel, turnStep, turnTarget, type TurnWatch, writeFollowChat } from "./followChat.ts"
import { busyThread, homeFlowOf } from "./homeFlow.ts"
import { chatTakesEscape, retryPayload, setChatOpen, useChatSide } from "./panelState.ts"
import { ThreadRow } from "./ThreadRow.tsx"
import { ThreadsMenu } from "./ThreadsMenu.tsx"
import { WriteRefOpenContext } from "./WriteRow.tsx"
import { isNode } from "../lib/dom.ts"

const HOME_PROMPTS = [
  { icon: ListIcon, label: "What's stuck?", fill: "What's in progress, and what's stuck?" },
  { icon: PlusIcon, label: "File ideas in Backlog", fill: "File these ideas in Backlog: " },
  { icon: ArrowRightLeftIcon, label: "Move search tasks to Todo", fill: "Move everything about search to Todo" },
] as const

const INITIAL_THREAD_LIMIT = 8

export function ChatHomePage() {
  if (!hasDesktopChat()) return <BrowserOnlyChatPage />
  return <DesktopChatHome />
}

function BrowserOnlyChatPage() {
  const sidebarHidden = useContext(SidebarContext) === "hidden"
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-chat-desktop-only="">
      <header
        className={`flex h-11 shrink-0 items-center gap-2 border-b border-line pr-4 ${sidebarHidden ? "pl-11" : "pl-4"}`}
      >
        <ChatMark size={15} />
        <h1 className="text-[13px] font-semibold text-ink">Chat</h1>
      </header>
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <span className="mb-3 flex size-10 items-center justify-center rounded-lg border border-line bg-sunken dark:bg-raised">
          <ChatMark size={20} />
        </span>
        <h2 className="text-[15px] font-semibold text-ink">Chat runs in the desktop app</h2>
        <p className="mt-1.5 max-w-[360px] text-[13px] leading-relaxed text-muted">
          Cello chat drives the Claude Code installed on your Mac, so it isn&apos;t available in a browser.
        </p>
      </div>
    </div>
  )
}

function DesktopChatHome() {
  const store = useDesktopChat()
  const board = useBoard()
  const workspaceId = useWorkspaceId()
  const navigate = useNavigate()
  const chatSide = useChatSide()
  const setChatDocked = useContext(ChatDockedContext)
  const viewerItem = useViewerItem()
  const sidebarHidden = useContext(SidebarContext) === "hidden"
  const params = useParams({ strict: false })
  const search = useSearch({ strict: false })
  const routeSessionId = params.sessionId ?? null
  const now = useNow()
  // Opening a thread, a send from here, a new chat started from a thread: the flow runs them as chat and the address change.
  const homeFlow = homeFlowOf(useRouter(), chatAtom, chatCommand)
  const { draft, scrollTrigger, homeSend, homeError, ...flow } = useAtomValue(homeFlow.atom)

  const [showAllThreads, setShowAllThreads] = useState(false)
  const [boardVisible, setBoardVisible] = useState(true)
  const [open, setOpen] = useState<DockedOpen | null>(null)
  const [dismissedTaskKey, setDismissedTaskKey] = useState<string | null>(null)

  const chatColRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const files = useChatFiles(window.celloDesktop?.chat)

  const chat = store?.chat ?? null
  const pendingSend = store?.pendingSend ?? null
  const status = chat?.status.status ?? "stopped"
  const checking = store === null || store.checking
  const running = (chat?.running ?? false) || pendingSend !== null
  const isInitialChecking = isChatInitialChecking(store)
  const isUnavailable = status === "off" || SETUP_STATUSES.has(status) || isInitialChecking
  const busy = chat ? busyThread(chat, pendingSend) : null
  const routeIsThread = routeSessionId !== null && isSessionId(routeSessionId)
  // The flow hears of a move once it has rendered; until then a failure it holds is the last address's.
  const openFailure = flow.openFailure?.sessionId === routeSessionId ? flow.openFailure : null

  const projects = board && workspaceId ? projectsOf(board, workspaceId) : []
  const validKeys = new Set(projects.map((p) => p.key.toUpperCase()))
  const threadMatchesRoute = routeSessionId !== null && chat !== null && chat.sessionId === routeSessionId
  const latestWrite = threadMatchesRoute && chat ? latestWriteRef(chat.items, validKeys) : null

  // Track the composer's picked project and follow the chat to another project when new writes land there.
  const [explicitAll, setExplicitAll] = useState(false)
  const [pickedState, setPickedState] = useState<DockedProjectState>(() => ({
    key: search.project ?? null,
    seenWriteId: latestWrite?.id ?? null,
  }))
  const [prevSearchProject, setPrevSearchProject] = useState(search.project)
  if (search.project !== prevSearchProject) {
    setPrevSearchProject(search.project)
    if (search.project) {
      setExplicitAll(false)
      setPickedState({ key: search.project, seenWriteId: latestWrite?.id ?? null })
    }
  }
  // Once projects load, default the picker from null to the first project unless the user explicitly chose All projects.
  if (!explicitAll && pickedState.key === null && projects.length > 0) {
    setPickedState({ key: projects[0]!.key, seenWriteId: latestWrite?.id ?? null })
  }
  // Reset open task and write-tracking baseline when switching threads.
  const [prevSessionId, setPrevSessionId] = useState<string | null>(routeSessionId)
  if (routeSessionId !== prevSessionId) {
    setPrevSessionId(routeSessionId)
    setOpen(null)
    setDismissedTaskKey(null)
    setPickedState((prev) => ({ key: prev.key, seenWriteId: null }))
  }
  // Follow new writes in the centered thread to whichever project they land in.
  const syncedPicked =
    routeSessionId !== null ? syncDockedProject(pickedState, { latestWrite, validKeys }) : pickedState
  if (syncedPicked !== pickedState) {
    setPickedState(syncedPicked)
    if (syncedPicked.key !== null) setExplicitAll(false)
  }

  // A key from the address that names no project (`?project=GONE`) reads as All projects, in the picker and the dock.
  const projectKey =
    explicitAll ||
    pickedState.key === null ||
    !projects.some((p) => p.key.toUpperCase() === pickedState.key!.toUpperCase())
      ? null
      : pickedState.key
  const pickedProject =
    projectKey === null ? null : (projects.find((p) => p.key.toUpperCase() === projectKey.toUpperCase()) ?? null)
  const dockedProjectKey = resolveDockedProject({
    pickedKey: projectKey,
    latestWrite,
    openCard: threadMatchesRoute ? (chat?.openCard ?? null) : null,
    projects,
  })
  const dockedProject =
    dockedProjectKey === null
      ? null
      : (projects.find((p) => p.key.toUpperCase() === dockedProjectKey.toUpperCase()) ?? null)

  // Tasks this thread wrote to, kept as the same map while a reply streams so the docked board doesn't redo its work.
  const [touched, setTouched] = useState<TouchedCache>(UNTOUCHED)
  const syncedTouched = syncTouched(touched, threadMatchesRoute && chat ? chat.items : [])
  if (syncedTouched !== touched) setTouched(syncedTouched)

  const activeTaskKey = open?.kind === "task" ? formatTaskKey(open.projectKey, open.number) : null
  if (dismissedTaskKey !== null && activeTaskKey !== dismissedTaskKey) {
    setDismissedTaskKey(null)
  }
  const sentTaskKey = activeTaskKey !== null && activeTaskKey !== dismissedTaskKey ? activeTaskKey : null

  // The milestone or page the docked board shows is the chat's page (CEL-254), as a board page's is (CEL-252): only in
  // the chat's project, and dismissible per page like the task.
  const openMilestone = open?.kind === "milestone" && board ? board.milestones[open.id] : undefined
  const panePage: { readonly page: ChatPage; readonly key: string; readonly label: string } | null =
    openMilestone && openMilestone.projectId === pickedProject?.id
      ? { page: { kind: "milestone", id: openMilestone.id }, key: `milestone:${openMilestone.id}`, label: openMilestone.name }
      : open?.kind === "doc" && board && pickedProject && open.projectKey.toUpperCase() === pickedProject.key.toUpperCase()
        ? { page: { kind: "doc", slug: open.slug }, key: `doc:${open.slug}`, label: documentBySlug(board, pickedProject.id, open.slug)?.title ?? open.slug }
        : null
  const [dismissedPage, setDismissedPage] = useState<string | null>(null)
  if (dismissedPage !== null && panePage?.key !== dismissedPage) setDismissedPage(null)
  const sentPage = panePage !== null && panePage.key !== dismissedPage ? panePage : null

  // Focus the composer on Chat home or an empty centered thread.
  const shouldFocusComposer =
    !isUnavailable &&
    status === "ready" &&
    (routeSessionId === null || (chat?.mode === "live" && chat.items.length === 0 && pendingSend === null))
  // An effect: focus is the DOM's, and the composer's textarea exists only once this has rendered.
  useEffect(() => {
    if (shouldFocusComposer) textareaRef.current?.focus({ preventScroll: true })
  }, [shouldFocusComposer, routeSessionId])

  // Esc stops a running turn when focus is inside the chat column or on body with nothing else open. An effect: it
  // listens on the window, for as long as a turn runs.
  useEffect(() => {
    if (!running || routeSessionId === null) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return
      const target = isNode(e.target) ? e.target : null
      if (!chatTakesEscape(target, chatColRef.current, document)) return
      e.preventDefault()
      e.stopPropagation()
      chatCommand({ kind: "stop" })
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [running, routeSessionId])

  const handleProjectPick = (key: string | null) => {
    setExplicitAll(key === null)
    setPickedState({ key, seenWriteId: latestWrite?.id ?? null })
  }

  const handlePickPrompt = (prompt: string) => {
    homeFlow.setDraft(prompt)
    const el = textareaRef.current
    if (el) {
      el.focus({ preventScroll: true })
      requestAnimationFrame(() => el.setSelectionRange(prompt.length, prompt.length))
    }
  }

  const sentFiles = { files: files.saving ? [] : files.ids, taken: files.clear }
  const handleSendFromHome = () => !files.saving && homeFlow.sendFromHome({ workspaceId, projectKey: pickedProject?.key ?? null }, sentFiles)

  const handleSendInThread = () =>
    !files.saving && homeFlow.sendInThread({ workspaceId, projectKey: pickedProject?.key ?? null, taskKey: sentTaskKey, page: sentPage?.page ?? null }, sentFiles)

  const handleNewChat = (seed?: string) => {
    if (seed) return homeFlow.startFrom(seed, pickedProject?.key ?? null)
    homeFlow.newChat()
    if (routeSessionId !== null) {
      void navigate({ to: "/chat", search: pickedProject ? { project: pickedProject.key } : {} })
    } else {
      textareaRef.current?.focus({ preventScroll: true })
    }
  }

  // The route opens it (the flow does), so a busy live thread is never cut off by a pick from a list.
  const handleOpenThread = (sessionId: string) => {
    homeFlow.leave()
    void navigate({
      to: "/chat/$sessionId",
      params: { sessionId },
      search: pickedProject ? { project: pickedProject.key } : {},
    })
  }

  const handleDeleteThread = (sessionId: string) => {
    chatCommand({ kind: "deleteThread", sessionId })
    if (sessionId === routeSessionId) {
      void navigate({ to: "/chat", search: pickedProject ? { project: pickedProject.key } : {} })
    }
  }

  const handleDockToBoard = () => {
    if (!dockedProject) return
    // The panel opens without its slide-in: the same chat moving to the project page, not a new one arriving.
    setChatOpen(true)
    void navigate({ to: "/$projectKey/issues", params: { projectKey: dockedProject.key } })
  }

  // A task key clicked with a doc open beside the chat: the doc closes so the task shows.
  const handleOpenTaskInDock = (task: DockedTaskRef) => {
    if (viewerItem !== null) closeViewer()
    setOpen({ kind: "task", ...task })
    setBoardVisible(true)
  }

  // A doc or diff opened from the docked task takes the board's place while it's open, so the chat keeps its room;
  // the chat still counts as docked beside a board, so the sidebar keeps its rail.
  const dockWanted =
    threadMatchesRoute && !isUnavailable && board !== null && workspaceId !== null && dockedProject !== null && boardVisible
  const dockShown = dockWanted && viewerItem === null
  // Effects: the shell lays out the sidebar around this page, from state it holds, so it hears after this renders.
  useEffect(() => {
    setChatDocked(dockWanted)
  }, [dockWanted, setChatDocked])
  useEffect(() => () => setChatDocked(false), [setChatDocked])

  // Follow chat (CEL-254): when a turn ends, the docked board opens what it made, or offers it in a pill when you
  // clicked or scrolled the board during the turn, or turned following off.
  const follow = readFollowChat(useStored(FOLLOW_CHAT_KEY))
  const [interacted, setInteracted] = useState(false)
  const [pill, setPill] = useState<PaneTarget | null>(null)
  const [flash, setFlash] = useState<DockedFlash | null>(null)
  const goTo = (target: PaneTarget) => {
    setPill(null)
    setBoardVisible(true)
    if (target.kind === "tasks") {
      setOpen(null)
      setFlash({ keys: new Set(target.keys), id: (flash?.id ?? 0) + 1 })
      return
    }
    // The pane shows the project it's in, and the chat's next message goes there with it as its page.
    const milestone = target.kind === "milestone" ? board?.milestones[target.id] : undefined
    const projectKey = target.kind === "milestone" ? (milestone ? board?.projects[milestone.projectId]?.key : undefined) : target.projectKey
    if (projectKey !== undefined && projectKey.toUpperCase() !== dockedProject?.key.toUpperCase()) {
      setExplicitAll(false)
      setPickedState({ key: projectKey, seenWriteId: latestWrite?.id ?? null })
    }
    setOpen(
      target.kind === "task"
        ? { kind: "task", projectKey: target.projectKey, number: target.number }
        : target.kind === "milestone"
          ? { kind: "milestone", id: target.id }
          : { kind: "doc", projectKey: target.projectKey, slug: target.slug },
    )
  }
  const turnNow: TurnWatch = { sessionId: threadMatchesRoute ? routeSessionId : null, running: threadMatchesRoute && running }
  const [turnWatch, setTurnWatch] = useState<TurnWatch>(turnNow)
  if (turnWatch.sessionId !== turnNow.sessionId || turnWatch.running !== turnNow.running) {
    const step = turnStep(turnWatch, turnNow)
    setTurnWatch(turnNow)
    if (step === "started") {
      setInteracted(false)
      setPill(null)
      setFlash(null)
    } else if (step === "ended" && chat) {
      const target = turnTarget(chat.items)
      const decision = followDecision(target, { follow, auto: dockShown, interacted })
      if (target !== null && decision === "jump") goTo(target)
      else if (decision === "pill") setPill(target)
    } else {
      setPill(null)
    }
  }

  const stopped = status === "stopped" && !checking
  const restarting = status === "stopped" && checking && !isInitialChecking

  // ---------- Chat home (`/chat`) ----------
  if (routeSessionId === null) {
    const threads = chat?.threads ?? []
    const visibleThreads = showAllThreads ? threads : threads.slice(0, INITIAL_THREAD_LIMIT)
    const activeWriteCount = chat ? committedWriteCount(chat.items) : 0

    return (
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-chat-home=""
        data-chat-status={checking ? "checking" : status}
      >
        <header
          className={`flex h-11 shrink-0 items-center gap-2 border-b border-line pr-3 ${sidebarHidden ? "pl-11" : "pl-4"}`}
        >
          <ChatMark size={15} />
          <h1 className="text-[13px] font-semibold text-ink">Chat</h1>
          <span className="flex-1" />
          {!isUnavailable ? (
            <Button variant="ghost" size="sm" onClick={() => handleNewChat()}>
              <SquarePenIcon aria-hidden className="size-3.5" />
              New chat
            </Button>
          ) : null}
        </header>

        {status === "off" ? (
          <OffView centered />
        ) : isInitialChecking ? (
          <CheckingView centered />
        ) : SETUP_STATUSES.has(status) && chat ? (
          <SetupView
            centered
            status={status}
            detail={chat.status.detail}
            claude={chat.status.claude}
            checkedAt={store?.checkedAt ?? null}
            checking={checking}
          />
        ) : chat ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-12">
            <div
              className={`mx-auto flex w-full max-w-[680px] flex-col ${threads.length === 0 ? "pt-32" : "pt-24"}`}
            >
              <div className="mb-5 flex items-center justify-center gap-2.5">
                <ChatMark size={24} />
                <h2 className="text-[22px] font-semibold tracking-[-0.01em] text-balance text-ink">
                  What should change on the board?
                </h2>
              </div>

              {stopped || restarting ? (
                <div className="mb-3">
                  <StoppedBar restarting={restarting} childExited={chat.error?.error === "child-exited"} />
                </div>
              ) : null}

              <ChatComposer
                size="home"
                placeholder="Ask about your projects, or say what to change"
                draft={draft}
                onDraftChange={homeFlow.setDraft}
                textareaRef={textareaRef}
                projects={projects}
                projectKey={projectKey}
                onProjectKeyChange={handleProjectPick}
                taskKey={null}
                onDismissTask={() => {}}
                running={false}
                cardOpen={false}
                approvalMode={chat.approvalMode}
                onApprovalModeChange={(mode) => chatCommand({ kind: "setApprovalMode", mode })}
                model={chat.model}
                effort={chat.effort}
                onModelChange={(model, effort) => chatCommand({ kind: "setModel", model, effort })}
                notice={
                  // Not for this page's own send while it lands: that's the thread it's going to.
                  busy !== null && homeSend === null ? <BusyNotice busy={busy} search={pickedProject ? { project: pickedProject.key } : {}} /> : null
                }
                disabled={status !== "ready" || homeSend !== null}
                showHint={false}
                files={files}
                onSend={handleSendFromHome}
                onStop={() => chatCommand({ kind: "stop" })}
              />

              {homeError !== null ? (
                <div className="mt-3">
                  <ErrorNotice
                    data-chat-home-error=""
                    message={homeError}
                    onRetry={handleSendFromHome}
                    retryDisabled={status !== "ready" || busy !== null || draft.trim() === ""}
                  />
                </div>
              ) : null}

              <div className="mt-3.5 flex flex-wrap justify-center gap-2">
                {HOME_PROMPTS.map(({ icon: Icon, label, fill }) => (
                  <Button
                    key={label}
                    variant="promptChip"
                    size="chip"
                    disabled={status !== "ready"}
                    onClick={() => handlePickPrompt(fill)}
                  >
                    <Icon aria-hidden className="size-3 shrink-0 text-muted" />
                    {label}
                  </Button>
                ))}
              </div>

              {threads.length === 0 ? (
                <div data-chat-home-empty="" className="mt-11 text-center text-[13px] leading-relaxed text-muted">
                  <p className="font-medium text-ink">No threads yet</p>
                  <p className="mt-0.5">Each conversation becomes a thread you can come back to. Threads stay on this Mac.</p>
                </div>
              ) : (
                <section aria-label="Recent threads" data-chat-home-threads="" className="mt-11">
                  <div className="flex items-center justify-between px-2.5 pb-1.5 text-xs font-medium text-muted">
                    <span>Threads</span>
                    {threads.length > INITIAL_THREAD_LIMIT ? (
                      <Button variant="more" size="sm" onClick={() => setShowAllThreads((was) => !was)}>
                        {showAllThreads ? "Show fewer" : `All ${threads.length}`}
                      </Button>
                    ) : null}
                  </div>
                  <div role="list" className="flex flex-col">
                    {visibleThreads.map((thread, idx) => {
                      const isLive = thread.sessionId === chat.sessionId
                      const waiting = isLive && chat.openCard !== null
                      const isWorking = isLive && running && !waiting
                      const changes = isLive && activeWriteCount > 0 ? activeWriteCount : null
                      return (
                        <div
                          key={thread.sessionId}
                          role="listitem"
                          className={idx === 0 ? "" : "border-t border-line"}
                        >
                          <ThreadRow
                            layout="home"
                            data-chat-home-thread={thread.sessionId}
                            thread={thread}
                            now={now}
                            waiting={waiting}
                            working={isWorking}
                            changes={changes}
                            onOpen={() => handleOpenThread(thread.sessionId)}
                          />
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}
            </div>
          </div>
        ) : null}
      </div>
    )
  }

  // ---------- Centered thread (`/chat/$sessionId`) ----------
  const touchedTasks = syncedTouched.touched
  const pendingColumns = threadMatchesRoute && chat ? pendingColumnTargetsOf(chat.openCard) : new Map()
  const retryCmd =
    threadMatchesRoute && chat && workspaceId
      ? retryPayload(store?.lastSend ?? null, chat.items, {
          workspaceId,
          projectKey: pickedProject?.key ?? null,
          taskKey: sentTaskKey,
        })
      : null

  return (
    <TaskOpenContext value={dockedProject ? handleOpenTaskInDock : null}>
      <WriteRefOpenContext
        value={
          dockedProject
            ? (ref) => {
                // As a task key does: a doc open beside the chat closes so the board shows.
                if (viewerItem !== null) closeViewer()
                goTo(ref)
              }
            : null
        }
      >
      <div
        className={`flex min-h-0 flex-1 ${chatSide === "right" ? "flex-row-reverse" : ""}`}
        data-chat-side={chatSide}
        data-chat-centered={routeSessionId}
        data-chat-status={checking ? "checking" : status}
      >
        <div ref={chatColRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header
            className={`flex h-11 shrink-0 items-center gap-1.5 border-b border-line pr-2 ${sidebarHidden ? "pl-11" : "pl-3"}`}
          >
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-[13px]">
              <Link
                to="/chat"
                search={dockedProject ? { project: dockedProject.key } : {}}
                className="shrink-0 rounded-sm px-1 font-medium text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
              >
                Chat
              </Link>
              <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
              {!isUnavailable && chat ? (
                <ThreadsMenu
                  variant="breadcrumb"
                  state={chat}
                  onOpenMenu={() => chatCommand({ kind: "listThreads" })}
                  onNewChat={() => handleNewChat()}
                  onOpenThread={handleOpenThread}
                  onRenameThread={(id, title) => chatCommand({ kind: "renameThread", sessionId: id, title })}
                  onDeleteThread={handleDeleteThread}
                  onAllThreads={() =>
                    void navigate({ to: "/chat", search: dockedProject ? { project: dockedProject.key } : {} })
                  }
                />
              ) : (
                <span className="truncate font-medium text-ink">Thread</span>
              )}
            </nav>
            <span className="flex-1" />
            {!isUnavailable ? (
              <Button variant="ghost" size="sm" onClick={() => handleNewChat()}>
                <SquarePenIcon aria-hidden className="size-3.5" />
                New chat
              </Button>
            ) : null}
            {dockedProject ? (
              <Button variant="secondary" size="sm" onClick={handleDockToBoard}>
                {chatSide === "left" ? (
                  <PanelLeftIcon aria-hidden className="size-3.5" />
                ) : (
                  <PanelRightIcon aria-hidden className="size-3.5" />
                )}
                Dock to the board
              </Button>
            ) : null}
            {dockedProject && !boardVisible ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Show board"
                tooltip="Show board"
                onClick={() => setBoardVisible(true)}
              >
                {chatSide === "left" ? (
                  <PanelRightOpenIcon className="size-3.5" />
                ) : (
                  <PanelLeftOpenIcon className="size-3.5" />
                )}
              </Button>
            ) : null}
          </header>

          {status === "off" ? (
            <OffView centered />
          ) : isInitialChecking ? (
            <CheckingView centered />
          ) : SETUP_STATUSES.has(status) && chat ? (
            <SetupView
              centered
              status={status}
              detail={chat.status.detail}
              claude={chat.status.claude}
              checkedAt={store?.checkedAt ?? null}
              checking={checking}
            />
          ) : chat && !threadMatchesRoute ? (
            <div className="mx-auto flex min-h-0 w-full max-w-[700px] flex-1 flex-col px-6 pt-16">
              {!routeIsThread || openFailure !== null ? (
                <ErrorNotice
                  data-chat-open-failed=""
                  message={
                    routeIsThread
                      ? `Couldn't open this thread. ${openFailure?.message ?? ""}`.trim()
                      : "Couldn't open this thread. This address doesn't name one."
                  }
                  onRetry={routeIsThread ? homeFlow.retryOpen : null}
                  retryDisabled={status !== "ready"}
                >
                  <LinkButton variant="ghost" size="sm" to="/chat" search={pickedProject ? { project: pickedProject.key } : {}}>
                    Back to chat
                  </LinkButton>
                </ErrorNotice>
              ) : busy !== null ? (
                <p data-chat-open-busy="" className="text-[13px] text-muted">
                  <BusyNotice busy={busy} search={pickedProject ? { project: pickedProject.key } : {}} /> to open this
                  one.
                </p>
              ) : (
                <div role="status" data-chat-opening="" className="flex items-center gap-2 text-[13px] text-muted">
                  Opening thread…
                  {/* No timer: if chat never answers, this is the way out. */}
                  <LinkButton variant="ghost" size="sm" to="/chat" search={pickedProject ? { project: pickedProject.key } : {}}>
                    Back to chat
                  </LinkButton>
                </div>
              )}
            </div>
          ) : chat ? (
            <>
              <ChatThread
                layout="centered"
                state={chat}
                pendingSend={pendingSend}
                projectName={pickedProject?.name ?? dockedProject?.name ?? null}
                onPickPrompt={handlePickPrompt}
                onDecide={chatCommand}
                onRetryError={
                  retryCmd
                    ? () => {
                        if (chatCommand(retryCmd)) homeFlow.scrolled()
                      }
                    : null
                }
                retryDisabled={status !== "ready" || running || chat.openCard !== null}
                scrollTrigger={scrollTrigger}
              />

              {stopped || restarting ? (
                <div className="mx-auto w-full max-w-[700px] shrink-0 px-6 pb-2">
                  <StoppedBar restarting={restarting} childExited={chat.error?.error === "child-exited"} />
                </div>
              ) : null}

              {chat.mode === "live" ? (
                <ChatComposer
                  size="centered"
                  placeholder={chat.openCard !== null ? "Or say how to narrow it" : "Ask about the board, or say what to change"}
                  draft={draft}
                  onDraftChange={homeFlow.setDraft}
                  textareaRef={textareaRef}
                  projects={projects}
                  projectKey={projectKey}
                  onProjectKeyChange={handleProjectPick}
                  taskKey={sentTaskKey}
                  onDismissTask={() => setDismissedTaskKey(activeTaskKey)}
                  page={sentPage ? { kind: sentPage.page.kind, label: sentPage.label } : null}
                  onDismissPage={() => setDismissedPage(panePage?.key ?? null)}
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
                  onSend={handleSendInThread}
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
        </div>

        {dockShown && board && workspaceId && dockedProject ? (
          <DockedBoard
            board={board}
            workspaceId={workspaceId}
            sessionId={routeSessionId}
            chatSide={chatSide}
            project={dockedProject}
            touchedTasks={touchedTasks}
            pendingColumns={pendingColumns}
            open={open}
            onOpenTask={handleOpenTaskInDock}
            onClose={() => setOpen(null)}
            onHide={() => setBoardVisible(false)}
            follow={follow}
            onFollowChange={(on) => writeStored(FOLLOW_CHAT_KEY, writeFollowChat(on))}
            pill={pill === null ? null : targetLabel(pill)}
            onPill={() => pill !== null && goTo(pill)}
            flash={flash}
            onInteract={() => {
              if (running && !interacted) setInteracted(true)
            }}
          />
        ) : null}
      </div>
      </WriteRefOpenContext>
    </TaskOpenContext>
  )
}

/** "Finish or stop <thread> first": the live thread a new chat or another thread would cut off, linked. */
function BusyNotice({
  busy,
  search,
}: {
  readonly busy: { readonly sessionId: string; readonly title: string | null }
  readonly search: ChatRouteSearch
}) {
  return (
    <>
      Finish or stop{" "}
      <Link
        to="/chat/$sessionId"
        params={{ sessionId: busy.sessionId }}
        search={search}
        data-chat-busy-link=""
        className="rounded-sm font-medium text-ink outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        {busy.title ?? "the open thread"}
      </Link>{" "}
      first
    </>
  )
}
