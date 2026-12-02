// One chat thread in a list (CEL-153): Chat home's recent threads and the threads menu. Its title, how long ago, and
// whether it waits on you, is working, or how many changes it made.
import type { ChatState } from "@cello/domain/chat"
import { Chip, RowButton } from "@cello/ui"
import type { Ref } from "react"
import { relativeTime } from "../lib/format.ts"
import { CHAT_COLOR } from "./ChatMark.tsx"

export interface ThreadRowProps {
  readonly thread: ChatState["threads"][number]
  readonly now: number
  readonly layout: "home" | "menu"
  /** The live thread waits on an approval card. */
  readonly waiting: boolean
  /** The live thread is running a reply. */
  readonly working?: boolean
  /** Changes the live thread committed, when there are any. */
  readonly changes?: number | null
  readonly onOpen: () => void
  readonly buttonRef?: Ref<HTMLButtonElement>
}

export function ThreadRow({
  thread,
  now,
  layout,
  waiting,
  working = false,
  changes = null,
  onOpen,
  buttonRef,
  ...data
}: ThreadRowProps & { readonly [attr: `data-${string}`]: string | undefined }) {
  const time = <span className="text-xs whitespace-nowrap text-muted tabular-nums">{relativeTime(thread.updatedAt, now)}</span>
  const state = waiting ? (
    <Chip size={layout === "menu" ? "sm" : "md"} tone="accent" data-chat-thread-waiting="">
      Waiting for you
    </Chip>
  ) : working ? (
    <span data-chat-thread-working="" className="inline-flex items-center gap-1.5 text-xs text-muted">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: CHAT_COLOR }} />
      Working
    </span>
  ) : null
  return (
    <RowButton {...data} ref={buttonRef} variant={layout === "home" ? "thread" : "threadCompact"} onClick={onOpen}>
      {layout === "home" ? (
        <>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium text-ink">{thread.title}</span>
            {changes !== null ? (
              <span className="mt-0.5 block text-xs text-muted tabular-nums">
                {changes} {changes === 1 ? "change" : "changes"}
              </span>
            ) : null}
          </span>
          <span className="flex shrink-0 items-center gap-3">
            {state}
            {time}
          </span>
        </>
      ) : (
        <>
          <span className="block truncate text-[13px] font-medium text-ink">{thread.title}</span>
          <span className="mt-0.5 flex items-center gap-1.5">
            {time}
            {state}
          </span>
        </>
      )}
    </RowButton>
  )
}
