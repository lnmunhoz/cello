// The docked chat panel (CEL-153): right edge of the main card on board pages, next to ViewerPanel.
// Resizable with ResizeHandle + useStoredWidth; handles off, checking, setup (signed-out, not-found,
// outdated, cannot-start), live conversation with threads, read-only/expired threads, and stopped bar.
import { projectsOf } from "@cello/client/sync/selectors"
import type { ChatStatus } from "@cello/domain/chat"
import { formatTaskKey } from "@cello/domain/taskKey"
import { useParams } from "@tanstack/react-router"
import { SquarePenIcon, TerminalIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Button, LinkButton } from "../components/ui/Button.tsx"
import { NoticeBar } from "../components/ui/NoticeBar.tsx"
import { ResizeHandle, useStoredWidth } from "../components/ui/ResizeHandle.tsx"
import { relativeTime } from "../lib/format.ts"
import { useBoard, useWorkspaceId } from "../lib/hooks.ts"
import { widthLimits, withSibling } from "../lib/resize.ts"
import { useNow } from "../lib/useNow.ts"
import { useTaskPlacement } from "../task/TaskPanel.tsx"
import { TASK_PANEL_WIDTH } from "../task/view.ts"
import { useViewerItem } from "../viewer/store.ts"
import { VIEWER_WIDTH, viewerTaskOf } from "../viewer/viewer.ts"
import { chatCommand, useDesktopChat } from "./chatAtom.ts"
import { ChatComposer } from "./ChatComposer.tsx"
import { ChatMark } from "./ChatMark.tsx"
import { ChatThread } from "./ChatThread.tsx"
import { CHAT_WIDTH, CHAT_WIDTH_KEY, chatTakesEscape, retryPayload, syncPickedProject } from "./panelState.ts"
import { ThreadsMenu } from "./ThreadsMenu.tsx"

const SETUP_STATUSES = new Set<ChatStatus>(["signed-out", "not-found", "outdated", "cannot-start"])

const STATUS_WORDS: Readonly<Record<ChatStatus, string>> = {
  "signed-out": "signed out",
  "not-found": "not found",
  outdated: "outdated",
  "cannot-start": "can't start",
  ready: "ready",
  stopped: "stopped",
  off: "off",
}

export function ChatPanel({
  routeProjectKey,
  onClose,
}: {
  readonly routeProjectKey: string
  readonly onClose: () => void
}) {
  const store = useDesktopChat()
  const board = useBoard()
  const workspaceId = useWorkspaceId()
  const viewerItem = useViewerItem()
  const params = useParams({ strict: false }) as { projectKey?: string; number?: string }
  const [width, resize] = useStoredWidth(CHAT_WIDTH_KEY, CHAT_WIDTH)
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
  const taskPlacement = useTaskPlacement(routeTaskKey !== null)
  const siblingMin = viewerItem !== null ? VIEWER_WIDTH.min : taskPlacement === "side" ? TASK_PANEL_WIDTH.min : 0
  const chatRule = withSibling(CHAT_WIDTH, siblingMin)
  const activeTaskKey = viewerTask ? formatTaskKey(viewerTask.projectKey, viewerTask.number) : routeTaskKey
  const [dismissedTaskKey, setDismissedTaskKey] = useState<string | null>(null)
  if (dismissedTaskKey !== null && activeTaskKey !== dismissedTaskKey) {
    setDismissedTaskKey(null)
  }
  const sentTaskKey = activeTaskKey !== null && activeTaskKey !== dismissedTaskKey ? activeTaskKey : null

  const panelRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const chat = store?.chat ?? null
  const pendingSend = store?.pendingSend ?? null
  const status = chat?.status.status ?? "stopped"
  const checking = store === null || store.checking
  const running = (chat?.running ?? false) || pendingSend !== null
  const hasConversation = chat !== null && (chat.items.length > 0 || pendingSend !== null || chat.mode !== "live")
  const isInitialChecking =
    store === null ||
    (store.checking &&
      status === "stopped" &&
      !hasConversation &&
      store.checkedAt === null &&
      chat?.status.claude === null &&
      chat?.status.detail === null &&
      chat?.error === null &&
      chat?.threads.length === 0)
  const isUnavailable = status === "off" || SETUP_STATUSES.has(status) || isInitialChecking

  // Refresh threads when the panel opens or becomes ready.
  useEffect(() => {
    if (status === "ready") chatCommand({ kind: "listThreads" })
  }, [status])

  // Focus the composer when opening an empty ready thread or starting a new chat.
  const emptyLive = !isUnavailable && status === "ready" && chat?.mode === "live" && chat.items.length === 0 && pendingSend === null
  useEffect(() => {
    if (emptyLive) textareaRef.current?.focus({ preventScroll: true })
  }, [emptyLive, chat?.sessionId])

  // Esc stops a running turn only when focus is inside the chat panel or on body with nothing else open.
  // Bubble phase so viewer, dialogs, popups, open rows, task panel and keyboard card moves always win first.
  useEffect(() => {
    if (!running) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return
      const target = e.target instanceof Node ? e.target : null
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

  const handleSend = () => {
    const text = draft.trim()
    if (!text || !workspaceId || running || chat?.openCard !== null || status !== "ready") return
    const sent = chatCommand({
      kind: "send",
      text,
      workspaceId,
      projectKey: pickedProject?.key ?? null,
      taskKey: sentTaskKey,
    })
    if (!sent) return
    setDraft("")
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

  return (
    <aside
      ref={panelRef}
      aria-label="Cello chat"
      data-side-panel="chat"
      data-chat-status={checking ? "checking" : status}
      style={{ width, ...widthLimits(chatRule) }}
      className="relative flex min-h-0 shrink-0 flex-col border-l border-line bg-surface"
    >
      <ResizeHandle edge="left" label="Resize chat" rule={chatRule} width={width} onResize={resize} />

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
            />
            <Button variant="ghost" size="icon" aria-label="New chat" title="New chat" onClick={() => handleNewChat()}>
              <SquarePenIcon className="size-3.5" />
            </Button>
          </>
        ) : (
          <span className="flex-1" />
        )}
        <Button variant="ghost" size="icon" aria-label="Close chat" title="Close" onClick={onClose}>
          <XIcon className="size-3.5" />
        </Button>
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
            onDecide={(cmd) => {
              chatCommand(cmd)
            }}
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
              <NoticeBar size="bar" data-chat-stopped="">
                <span aria-hidden className="size-2 shrink-0 rounded-full bg-danger" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                  {restarting
                    ? "Restarting chat…"
                    : chat.error?.error === "child-exited"
                      ? "Chat stopped unexpectedly."
                      : "Chat stopped."}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={restarting}
                  onClick={() => chatCommand({ kind: "status" })}
                >
                  Restart
                </Button>
              </NoticeBar>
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
              running={running}
              cardOpen={chat.openCard !== null}
              disabled={status !== "ready"}
              showHint={chat.items.length === 0 && !running && chat.error === null}
              onSend={handleSend}
              onStop={() => chatCommand({ kind: "stop" })}
            />
          ) : (
            <div
              data-chat-readonly-bar=""
              className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-sunken px-4 py-3 dark:bg-surface"
            >
              <span className="text-xs text-muted">
                {chat.mode === "expired" ? "This chat expired." : "This chat is read-only."}
              </span>
              <Button
                variant="primary"
                size="sm"
                disabled={status !== "ready"}
                onClick={() => handleNewChat(chat.sessionId ?? undefined)}
              >
                Start a new chat from here
              </Button>
            </div>
          )}
        </>
      ) : null}
    </aside>
  )
}

function CheckingView() {
  return (
    <div className="flex min-h-0 flex-1 flex-col px-6 pt-14" role="status" data-chat-checking="">
      <ChatMark size={20} />
      <p className="mt-3 text-[13px] text-muted">Checking Claude Code…</p>
    </div>
  )
}

function OffView() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-start px-6 pt-12" data-chat-off="">
      <span className="mb-3.5 flex size-9 items-center justify-center rounded-lg border border-line bg-sunken dark:bg-raised">
        <ChatMark size={18} />
      </span>
      <h3 className="text-[15px] font-semibold text-ink">Cello chat is off</h3>
      <p className="mt-1.5 mb-4 max-w-[300px] text-[13px] leading-relaxed text-muted">
        Chat asks the board in plain words. It runs the Claude Code installed on this Mac, signed in with its own account.
      </p>
      <LinkButton to="/settings" variant="primary" size="md">
        Turn on in Settings
      </LinkButton>
    </div>
  )
}

function SetupView({
  status,
  detail,
  claude,
  checkedAt,
  checking,
}: {
  readonly status: ChatStatus
  readonly detail: string | null
  readonly claude: { readonly path: string; readonly version: string } | null
  readonly checkedAt: number | null
  readonly checking: boolean
}) {
  const now = useNow()
  const codeClass =
    "rounded border border-line bg-sunken px-1 py-px font-mono text-[12px] text-ink dark:border-transparent dark:bg-hover"

  const copy = (() => {
    switch (status) {
      case "signed-out":
        return {
          title: "Sign in to Claude Code",
          body: "Cello chat runs on the Claude Code installed on this Mac and uses its sign-in.",
          steps: [
            <>Open a terminal and run <code className={codeClass}>claude</code></>,
            <>Sign in when it asks</>,
            <>Come back and press Retry</>,
          ],
        }
      case "not-found":
        return {
          title: "Claude Code isn't installed",
          body: "Cello chat runs on the Claude Code installed on this Mac. It needs version 2.1.274 or later.",
          steps: [
            <>Install Claude Code on this Mac</>,
            <>Open a terminal, run <code className={codeClass}>claude</code> and sign in</>,
            <>Come back and press Retry</>,
          ],
        }
      case "outdated":
        return {
          title: "Update Claude Code",
          body: detail ?? "Cello chat needs Claude Code 2.1.274 or later.",
          steps: [
            <>Open a terminal and run <code className={codeClass}>claude update</code></>,
            <>Come back and press Retry</>,
          ],
        }
      default:
        return {
          title: "Claude Code couldn't start",
          body: detail ?? "Cello couldn't start Claude Code on this Mac.",
          steps: [
            <>Open a terminal and run <code className={codeClass}>claude --version</code> to check it works</>,
            <>Come back and press Retry</>,
          ],
        }
    }
  })()

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-12 pb-6" data-chat-setup={status}>
      <span className="mb-3.5 flex size-9 items-center justify-center rounded-lg border border-line bg-sunken text-muted dark:bg-raised">
        <TerminalIcon aria-hidden className="size-4" />
      </span>
      <h3 className="text-[15px] font-semibold text-ink">{copy.title}</h3>
      <p className="mt-1.5 max-w-[310px] text-[13px] leading-relaxed text-muted">{copy.body}</p>
      <ol className="my-4 flex flex-col gap-2.5 text-[13px] text-ink">
        {copy.steps.map((step, i) => (
          <li key={i} className="grid grid-cols-[22px_1fr] items-baseline">
            <span aria-hidden className="text-xs text-faint tabular-nums">
              {i + 1}
            </span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <div className="flex items-center gap-2">
        <Button variant="primary" size="md" disabled={checking} onClick={() => chatCommand({ kind: "status" })}>
          {checking ? "Checking…" : "Retry"}
        </Button>
        <Button variant="ghost" size="md" onClick={() => chatCommand({ kind: "setEnabled", on: false })}>
          Turn off chat
        </Button>
      </div>
      {claude || checkedAt !== null ? (
        <p className="mt-3 text-xs text-muted">
          {[
            claude ? `Claude Code ${claude.version}` : null,
            STATUS_WORDS[status],
            checkedAt !== null ? `checked ${relativeTime(checkedAt, now)}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </div>
  )
}
