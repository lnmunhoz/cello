// The chat message stream (CEL-153), shared with slice 6's Chat home: ScrollArea with stick-to-end,
// empty state with example prompts, user messages, folded read rows, approval cards and decided card
// outcomes, write rows with live task links, streaming markdown, inline error notice, and expired view.
import { SentFiles } from "./ChatFileChips.tsx"
import { type ChatCommand, type ChatState, isExternalApproval } from "@cello/domain/chat"
import {
  Button,
  Collapsible,
  CollapsibleChevron,
  CollapsiblePanel,
  CollapsibleTrigger,
  createScrollAreaController,
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollToEnd,
  ScrollAreaViewport,
} from "@cello/ui"
import { ArrowRightLeftIcon, ListIcon, PlusIcon, SearchIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { Markdown } from "../markdown/Markdown.tsx"
import { ErrorNotice } from "./ChatStatusViews.tsx"
import { ApprovalCard, DecidedCardRow } from "./ApprovalCard.tsx"
import { ChatMark } from "./ChatMark.tsx"
import { ExternalApprovalCard } from "./ExternalApprovalCard.tsx"
import { ExternalRow } from "./ExternalRow.tsx"
import { PlainApprovalCard } from "./PlainApprovalCard.tsx"
import { groupItems, readsSummary, type ToolItem } from "./groupItems.ts"
import { WriteRow } from "./WriteRow.tsx"

const EXAMPLE_PROMPTS = [
  { icon: ListIcon, label: "What's in progress, and what's stuck?", fill: "What's in progress, and what's stuck?" },
  { icon: PlusIcon, label: "File these ideas in Backlog: …", fill: "File these ideas in Backlog: " },
  { icon: ArrowRightLeftIcon, label: "Move everything about search to Todo", fill: "Move everything about search to Todo" },
] as const

export function ChatThread({
  state,
  pendingSend = null,
  projectName,
  layout = "panel",
  onPickPrompt,
  onDecide,
  onRetryError,
  retryDisabled = false,
  scrollTrigger,
}: {
  readonly state: ChatState
  /** Optimistic user message shown between Send and the first event. */
  readonly pendingSend?: string | null
  readonly projectName: string | null
  readonly layout?: "panel" | "centered"
  readonly onPickPrompt: (prompt: string) => void
  /** False when the answer couldn't be sent. */
  readonly onDecide: (command: Extract<ChatCommand, { kind: "decide" }>) => boolean
  readonly onRetryError: (() => void) | null
  readonly retryDisabled?: boolean
  /** Increment when the human sends a message so the viewport jumps to the bottom. */
  readonly scrollTrigger: number
}) {
  const [controller] = useState(createScrollAreaController)
  const items = pendingSend !== null ? [...state.items, { kind: "user" as const, text: pendingSend }] : state.items
  const running = state.running || pendingSend !== null
  const blocks = groupItems(items, state.openCard?.toolUseId ?? null)
  // Animate only blocks and cards arriving live, never items already present when opening a thread or reloading.
  const [settledSession, setSettledSession] = useState(state.sessionId)
  const [settledCount, setSettledCount] = useState(blocks.length)
  const [initialOpenCardId, setInitialOpenCardId] = useState<string | null>(state.openCard?.requestId ?? null)
  if (settledSession !== state.sessionId) {
    setSettledSession(state.sessionId)
    setSettledCount(blocks.length)
    setInitialOpenCardId(state.openCard?.requestId ?? null)
  } else if (blocks.length < settledCount) {
    setSettledCount(blocks.length)
  }

  useEffect(() => {
    if (scrollTrigger > 0) controller.scrollToEnd({ behavior: "instant" })
  }, [controller, scrollTrigger])

  const centered = layout === "centered"

  const showError = state.error !== null && state.error.error !== "child-exited"
  if (state.mode === "expired") {
    return (
      <div
        className={
          centered
            ? "mx-auto flex min-h-0 w-full max-w-[700px] flex-1 flex-col px-6 pt-16"
            : "flex min-h-0 flex-1 flex-col px-6 pt-14"
        }
        data-chat-expired=""
      >
        <ChatMark size={20} />
        <h3 className="mt-3 text-[15px] font-semibold text-ink">This chat expired</h3>
        <p className="mt-1.5 max-w-[340px] text-[13px] leading-relaxed text-muted">
          Claude Code no longer has this conversation on disk. Start a new chat to ask something fresh.
        </p>
        {showError && state.error ? (
          <div className="mt-4">
            <ErrorNotice data-chat-error="" message={state.error.message} />
          </div>
        ) : null}
      </div>
    )
  }

  // Only the servers this chat's Claude Code actually connected to.
  const loaded = (state.servers ?? []).filter((s) => state.mcpServers.includes(s.name) && s.status === "connected").map((s) => s.name)
  const empty = blocks.length === 0 && state.openCard === null && !running && !showError && state.mode === "live"
  if (empty) {
    return (
      <div
        className={
          centered
            ? "mx-auto flex min-h-0 w-full max-w-[700px] flex-1 flex-col overflow-y-auto px-6 pt-16 pb-4"
            : "flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pt-14 pb-4"
        }
        data-chat-empty=""
      >
        <ChatMark size={20} />
        <p className="mt-2.5 text-[14px] font-medium text-ink">
          {projectName ? `Ask about ${projectName}, or say what to change.` : "Ask about your board, or say what to change."}
        </p>
        <p className="mt-1 max-w-[300px] text-[13px] leading-relaxed text-muted">
          {loaded.length === 0
            ? "It reads and changes tasks on this board, nothing else."
            : `It reads and changes tasks on this board, and can use ${loaded.join(", ")}.`}{" "}
          {state.approvalMode === "full"
            ? "Full access is on: board changes, archive, and calls to other servers run without asking."
            : state.approvalMode === "auto"
            ? "Auto is on: board changes apply without asking; archive, and calls to other servers, still ask."
            : "Every change asks you first."}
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

  // Show "Working…" while a turn runs until an approval card opens, a write is running, or assistant text streams.
  const lastBlock = blocks.at(-1)
  const waitingForToken =
    running &&
    state.openCard === null &&
    !(lastBlock?.kind === "assistant" && lastBlock.text.length > 0) &&
    !((lastBlock?.kind === "write" || lastBlock?.kind === "external") && lastBlock.tool.ok === null)
  // Servers switched on that this chat's Claude Code couldn't reach: the reply goes on without them.
  const down = (state.servers ?? []).filter((s) => state.mcpServers.includes(s.name) && (s.status === "failed" || s.status === "needs-auth"))

  return (
    <ScrollArea stickToEnd controller={controller}>
      <ScrollAreaViewport
        role="log"
        aria-label="Chat messages"
        aria-live="polite"
        data-chat-stream=""
        data-chat-layout={layout}
      >
        <ScrollAreaContent layout={centered ? "streamPage" : "stream"}>
          {blocks.map((block, index) => {
            const fresh = index >= settledCount
            switch (block.kind) {
              case "user":
                return (
                  <div
                    key={block.key}
                    data-chat-item="user"
                    className={`rounded-lg border border-line bg-sunken px-3 py-2 leading-relaxed break-words whitespace-pre-wrap text-ink dark:bg-raised ${centered ? "text-[14px]" : "text-[13px]"} ${fresh ? "chat-enter" : ""}`}
                  >
                    {block.text}
                    <SentFiles files={block.files} />
                  </div>
                )
              case "reads":
                return <ReadsRow key={block.key} tools={block.tools} fresh={fresh} />
              case "card":
                return (
                  <DecidedCardRow
                    key={block.key}
                    title={block.title}
                    outcome={block.outcome}
                    auto={block.auto}
                    fresh={fresh}
                  />
                )
              case "write":
                return <WriteRow key={block.key} tool={block.tool} fresh={fresh} />
              case "external":
                return <ExternalRow key={block.key} tool={block.tool} fresh={fresh} />
              case "assistant":
                return (
                  <div key={block.key} data-chat-item="assistant" className={fresh ? "chat-enter" : ""}>
                    <Markdown source={block.text} images="text" empty="" />
                  </div>
                )
            }
            return block satisfies never
          })}

          {state.openCard !== null && isExternalApproval(state.openCard) ? (
            <ExternalApprovalCard
              key={state.openCard.requestId}
              card={state.openCard}
              fresh={state.openCard.requestId !== initialOpenCardId}
              onDecide={onDecide}
            />
          ) : state.openCard?.plain === true ? (
            <PlainApprovalCard
              key={state.openCard.requestId}
              card={state.openCard}
              fresh={state.openCard.requestId !== initialOpenCardId}
              onDecide={onDecide}
            />
          ) : state.openCard !== null ? (
            <ApprovalCard
              key={state.openCard.requestId}
              card={state.openCard}
              projectName={projectName}
              fresh={state.openCard.requestId !== initialOpenCardId}
              onDecide={onDecide}
            />
          ) : null}

          {waitingForToken ? (
            <p data-chat-working="" className="chat-enter text-[13px] text-muted">
              Working…
            </p>
          ) : null}

          {down.length > 0 ? (
            <p data-chat-servers-down="" className="text-xs text-muted">
              {down.map((s) => s.name).join(", ")} {down.length === 1 ? "isn't" : "aren't"} connected
              {down.some((s) => s.status === "needs-auth") ? " (sign in with claude in a terminal)" : ""}. Chat goes on without{" "}
              {down.length === 1 ? "it" : "them"}; see Settings → Chat.
            </p>
          ) : null}

          {showError && state.error ? (
            <ErrorNotice
              data-chat-error=""
              message={state.error.message}
              onRetry={onRetryError}
              retryDisabled={retryDisabled}
            />
          ) : null}
        </ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollAreaScrollToEnd aria-label="Scroll to latest" />
    </ScrollArea>
  )
}

function ReadsRow({ tools, fresh }: { readonly tools: ReadonlyArray<ToolItem>; readonly fresh: boolean }) {
  const label = readsSummary(tools)
  return (
    <div data-chat-reads="" className={`-mx-1.5 flex flex-col ${fresh ? "chat-enter" : ""}`}>
      <Collapsible>
        <CollapsibleTrigger variant="stream">
          <SearchIcon aria-hidden className="size-3 shrink-0 text-faint" />
          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          <CollapsibleChevron size="sm" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ol className="mt-0.5 flex flex-col gap-0.5 pr-1.5 pl-6 text-xs text-muted" data-chat-reads-list="">
            {tools.map((tool) => (
              <li key={tool.toolUseId} className={`truncate ${tool.ok === false ? "text-danger" : ""}`}>
                {tool.summary || tool.tool}
              </li>
            ))}
          </ol>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  )
}
