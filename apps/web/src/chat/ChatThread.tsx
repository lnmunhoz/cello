// The chat message stream (CEL-153), shared with slice 6's Chat home: ScrollArea with stick-to-end,
// empty state with example prompts, user messages, folded read rows, streaming markdown with live
// task links, inline error NoticeBar with Try again, and expired thread view.
import type { ChatState } from "@cello/domain/chat"
import {
  createScrollAreaController,
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollToEnd,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area"
import { ActivityIcon, ChevronDownIcon, ChevronRightIcon, CircleAlertIcon, ListIcon, SearchIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Button } from "../components/ui/Button.tsx"
import { Markdown } from "../components/ui/Markdown.tsx"
import { NoticeBar } from "../components/ui/NoticeBar.tsx"
import { ChatMark } from "./ChatMark.tsx"
import { groupItems, readsSummary, type ToolItem } from "./groupItems.ts"

// TODO(slice 5): include write-action examples once write tools and approval cards ship.
const EXAMPLE_PROMPTS = [
  { icon: ListIcon, label: "What's in progress, and what's stuck?", fill: "What's in progress, and what's stuck?" },
  { icon: SearchIcon, label: "Find tasks about …", fill: "Find tasks about " },
  { icon: ActivityIcon, label: "What changed on the board this week?", fill: "What changed on the board this week?" },
] as const

export function ChatThread({
  state,
  pendingSend = null,
  projectName,
  onPickPrompt,
  onRetryError,
  retryDisabled = false,
  scrollTrigger,
}: {
  readonly state: ChatState
  /** Optimistic user message shown between Send and the first event. */
  readonly pendingSend?: string | null
  readonly projectName: string | null
  readonly onPickPrompt: (prompt: string) => void
  readonly onRetryError: (() => void) | null
  readonly retryDisabled?: boolean
  /** Increment when the human sends a message so the viewport jumps to the bottom. */
  readonly scrollTrigger: number
}) {
  const [controller] = useState(createScrollAreaController)
  const items = pendingSend !== null ? [...state.items, { kind: "user" as const, text: pendingSend }] : state.items
  const running = state.running || pendingSend !== null
  const blocks = groupItems(items)
  // Animate only blocks arriving live, never items already present when opening a thread or mounting.
  const [settledSession, setSettledSession] = useState(state.sessionId)
  const [settledCount, setSettledCount] = useState(blocks.length)
  if (settledSession !== state.sessionId) {
    setSettledSession(state.sessionId)
    setSettledCount(blocks.length)
  }

  useEffect(() => {
    if (scrollTrigger > 0) controller.scrollToEnd({ behavior: "instant" })
  }, [controller, scrollTrigger])

  if (state.mode === "expired") {
    return (
      <div className="flex min-h-0 flex-1 flex-col px-6 pt-14" data-chat-expired="">
        <ChatMark size={20} />
        <h3 className="mt-3 text-[15px] font-semibold text-ink">This chat expired</h3>
        <p className="mt-1.5 max-w-[300px] text-[13px] leading-relaxed text-muted">
          Claude Code no longer has this conversation on disk. Start a new chat to ask something fresh.
        </p>
      </div>
    )
  }

  const showError = state.error !== null && state.error.error !== "child-exited"
  const empty = blocks.length === 0 && !running && !showError && state.mode === "live"
  if (empty) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-14 pb-4" data-chat-empty="">
        <ChatMark size={20} />
        <p className="mt-2.5 text-[14px] font-medium text-ink">
          {projectName ? `Ask about ${projectName}.` : "Ask about your board."}
        </p>
        {/* TODO(slice 5): mention changing tasks and approval cards once write tools ship. */}
        <p className="mt-1 max-w-[300px] text-[13px] leading-relaxed text-muted">
          It reads tasks, comments, docs and activity on this board, nothing else.
        </p>
        <div className="mt-5 flex flex-col gap-1.5">
          {EXAMPLE_PROMPTS.map(({ icon: Icon, label, fill }) => (
            <Button key={label} variant="prompt" size="prompt" onClick={() => onPickPrompt(fill)}>
              <Icon aria-hidden className="size-3.5 shrink-0 text-muted" />
              <span className="min-w-0 truncate">{label}</span>
            </Button>
          ))}
        </div>
      </div>
    )
  }

  // Show "Working…" while a turn runs until the first assistant token of this turn arrives.
  const lastBlock = blocks.at(-1)
  const waitingForToken = running && !(lastBlock?.kind === "assistant" && lastBlock.text.length > 0)

  return (
    <ScrollArea stickToEnd controller={controller} className="relative flex min-h-0 flex-1 flex-col">
      <ScrollAreaViewport
        role="log"
        aria-label="Chat messages"
        aria-live="polite"
        data-chat-stream=""
        className="min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ScrollAreaContent className="flex min-h-full flex-col justify-end gap-3.5 px-4 pt-4 pb-2">
          {blocks.map((block, index) => {
            const fresh = index >= settledCount
            if (block.kind === "user") {
              return (
                <div
                  key={block.key}
                  data-chat-item="user"
                  className={`rounded-lg border border-line bg-sunken px-3 py-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-ink dark:bg-raised ${fresh ? "chat-enter" : ""}`}
                >
                  {block.text}
                </div>
              )
            }
            if (block.kind === "reads") {
              return <ReadsRow key={block.key} tools={block.tools} fresh={fresh} />
            }
            return (
              <div key={block.key} data-chat-item="assistant" className={fresh ? "chat-enter" : ""}>
                <Markdown source={block.text} images="text" empty="" />
              </div>
            )
          })}

          {waitingForToken ? (
            <p data-chat-working="" className="chat-enter text-[13px] text-muted">
              Working…
            </p>
          ) : null}

          {showError && state.error ? (
            <NoticeBar variant="error" size="bar" layout="block" data-chat-error="">
              <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />
              <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
                <p className="leading-relaxed text-ink">{state.error.message}</p>
                {onRetryError ? (
                  <Button variant="secondary" size="sm" disabled={retryDisabled} onClick={onRetryError}>
                    Try again
                  </Button>
                ) : null}
              </div>
            </NoticeBar>
          ) : null}
        </ScrollAreaContent>
      </ScrollAreaViewport>
      <div className="pointer-events-none absolute right-3 bottom-2 z-10">
        <ScrollAreaScrollToEnd aria-label="Scroll to latest" render={<Button variant="scrollToEnd" size="iconMd" />}>
          <ChevronDownIcon aria-hidden className="size-4" />
        </ScrollAreaScrollToEnd>
      </div>
    </ScrollArea>
  )
}

function ReadsRow({ tools, fresh }: { readonly tools: ReadonlyArray<ToolItem>; readonly fresh: boolean }) {
  const [open, setOpen] = useState(false)
  const label = readsSummary(tools)
  return (
    <div data-chat-reads="" className={`-mx-1.5 flex flex-col ${fresh ? "chat-enter" : ""}`}>
      <Button variant="disclosure" size="rowSm" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        <SearchIcon aria-hidden className="size-3 shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        <ChevronRightIcon
          aria-hidden
          className={`size-3 shrink-0 text-faint transition-transform duration-(--motion-fast) ease-motion-out ${open ? "rotate-90" : ""}`}
        />
      </Button>
      {open ? (
        <ol className="mt-0.5 flex flex-col gap-0.5 pr-1.5 pl-6 text-xs text-muted" data-chat-reads-list="">
          {tools.map((tool) => (
            <li key={tool.toolUseId} className={`truncate ${tool.ok === false ? "text-danger" : ""}`}>
              {tool.summary || tool.tool}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}
