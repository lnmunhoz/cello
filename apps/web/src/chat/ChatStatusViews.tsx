// Shared status, setup, stopped, and read-only views for the docked chat panel and Chat home (CEL-153).
import type { ChatStatus } from "@cello/domain/chat"
import { CircleAlertIcon, TerminalIcon } from "lucide-react"
import type { ReactNode } from "react"
import { Button, LinkButton } from "../components/ui/Button.tsx"
import { NoticeBar } from "../components/ui/NoticeBar.tsx"
import { relativeTime } from "../lib/format.ts"
import { useNow } from "../lib/useNow.ts"
import { chatCommand, type ChatStoreState } from "./chatAtom.ts"
import { ChatMark } from "./ChatMark.tsx"

export const SETUP_STATUSES: ReadonlySet<ChatStatus> = new Set<ChatStatus>([
  "signed-out",
  "not-found",
  "outdated",
  "cannot-start",
])

const STATUS_WORDS: Readonly<Record<ChatStatus, string>> = {
  "signed-out": "signed out",
  "not-found": "not found",
  outdated: "outdated",
  "cannot-start": "can't start",
  ready: "ready",
  stopped: "stopped",
  off: "off",
}

/** True while waiting for the very first status check before any conversation, error, or thread exists. */
export const isChatInitialChecking = (store: ChatStoreState | null): boolean => {
  if (store === null) return true
  const { chat } = store
  const hasConversation = chat.items.length > 0 || store.pendingSend !== null || chat.mode !== "live"
  return (
    store.checking &&
    chat.status.status === "stopped" &&
    !hasConversation &&
    store.checkedAt === null &&
    chat.status.claude === null &&
    chat.status.detail === null &&
    chat.error === null &&
    chat.threads.length === 0
  )
}

export function CheckingView({ centered = false }: { readonly centered?: boolean }) {
  return (
    <div
      className={
        centered
          ? "mx-auto flex min-h-0 w-full max-w-[440px] flex-1 flex-col items-start px-6 pt-28"
          : "flex min-h-0 flex-1 flex-col px-6 pt-14"
      }
      role="status"
      data-chat-checking=""
    >
      <ChatMark size={20} />
      <p className="mt-3 text-[13px] text-muted">Checking Claude Code…</p>
    </div>
  )
}

export function OffView({ centered = false }: { readonly centered?: boolean }) {
  return (
    <div
      className={
        centered
          ? "mx-auto flex min-h-0 w-full max-w-[440px] flex-1 flex-col items-start px-6 pt-24"
          : "flex min-h-0 flex-1 flex-col items-start px-6 pt-12"
      }
      data-chat-off=""
    >
      <span className="mb-3.5 flex size-9 items-center justify-center rounded-lg border border-line bg-sunken dark:bg-raised">
        <ChatMark size={18} />
      </span>
      <h3 className="text-[15px] font-semibold text-ink">Cello chat is off</h3>
      <p className="mt-1.5 mb-4 max-w-[320px] text-[13px] leading-relaxed text-muted">
        Chat asks the board in plain words. It runs the Claude Code installed on this Mac, signed in with its own account.
      </p>
      <LinkButton to="/settings" variant="primary" size="md">
        Turn on in Settings
      </LinkButton>
    </div>
  )
}

export function SetupView({
  status,
  detail,
  claude,
  checkedAt,
  checking,
  centered = false,
}: {
  readonly status: ChatStatus
  readonly detail: string | null
  readonly claude: { readonly path: string; readonly version: string } | null
  readonly checkedAt: number | null
  readonly checking: boolean
  readonly centered?: boolean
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
    <div
      className={
        centered
          ? "mx-auto flex min-h-0 w-full max-w-[440px] flex-1 flex-col overflow-y-auto px-6 pt-24 pb-8"
          : "flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-12 pb-6"
      }
      data-chat-setup={status}
    >
      <span className="mb-3.5 flex size-9 items-center justify-center rounded-lg border border-line bg-sunken text-muted dark:bg-raised">
        <TerminalIcon aria-hidden className="size-4" />
      </span>
      <h3 className="text-[15px] font-semibold text-ink">{copy.title}</h3>
      <p className="mt-1.5 max-w-[340px] text-[13px] leading-relaxed text-muted">{copy.body}</p>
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

export function StoppedBar({
  restarting,
  childExited,
}: {
  readonly restarting: boolean
  readonly childExited: boolean
}) {
  return (
    <NoticeBar size="bar" data-chat-stopped="">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-danger" />
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
        {restarting ? "Restarting chat…" : childExited ? "Chat stopped unexpectedly." : "Chat stopped."}
      </span>
      <Button variant="secondary" size="sm" disabled={restarting} onClick={() => chatCommand({ kind: "status" })}>
        Restart
      </Button>
    </NoticeBar>
  )
}

export function ReadOnlyBar({
  expired,
  disabled,
  onStartNew,
}: {
  readonly expired: boolean
  readonly disabled: boolean
  readonly onStartNew: () => void
}) {
  return (
    <div
      data-chat-readonly-bar=""
      className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-sunken px-4 py-3 dark:bg-surface"
    >
      <span className="text-xs text-muted">{expired ? "This chat expired." : "This chat is read-only."}</span>
      <Button variant="primary" size="sm" disabled={disabled} onClick={onStartNew}>
        Start a new chat from here
      </Button>
    </div>
  )
}

/** A chat error in place: the message, then Try again when there's something to retry. */
export function ErrorNotice({
  message,
  onRetry = null,
  retryDisabled = false,
  children,
  ...data
}: {
  readonly message: string
  readonly onRetry?: (() => void) | null
  readonly retryDisabled?: boolean
  readonly children?: ReactNode
} & { readonly [attr: `data-${string}`]: string }) {
  return (
    <NoticeBar variant="error" size="bar" layout="block" {...data}>
      <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <p className="leading-relaxed text-ink">{message}</p>
        {onRetry || children ? (
          <div className="flex items-center gap-2">
            {onRetry ? (
              <Button variant="secondary" size="sm" disabled={retryDisabled} onClick={onRetry}>
                Try again
              </Button>
            ) : null}
            {children}
          </div>
        ) : null}
      </div>
    </NoticeBar>
  )
}
