// What both approval cards share (CEL-153, CEL-241): the frame, the focus a card takes as it opens, one answer sent,
// and the line saying when that answer couldn't be sent.
import type { ChatCommand } from "@cello/domain/chat"
import { Button } from "@cello/ui"
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react"

type Decide = (command: Extract<ChatCommand, { kind: "decide" }>) => boolean

export interface CardAnswer {
  readonly submitted: boolean
  readonly sendFailed: boolean
  /** Sends the answer once; a send that failed unlocks the card. */
  readonly decide: (command: Extract<ChatCommand, { kind: "decide" }>) => void
  readonly sectionRef: RefObject<HTMLElement | null>
  /** Where the card puts focus as it opens; the card itself when unset. */
  readonly focusRef: RefObject<HTMLButtonElement | null>
}

/** `onDecide` is false when the answer couldn't be sent. */
export function useCardAnswer(requestId: string, onDecide: Decide): CardAnswer {
  const [submitted, setSubmitted] = useState(false)
  const [sendFailed, setSendFailed] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)
  const focusRef = useRef<HTMLButtonElement>(null)

  // A card opening takes focus from the composer (or from nowhere), never from the board, onto a place where Enter
  // does nothing, so a key meant for the composer can't approve.
  useEffect(() => {
    const active = document.activeElement
    if (active !== null && active !== document.body && active.closest("[data-chat-composer]") === null) return
    ;(focusRef.current ?? sectionRef.current)?.focus({ preventScroll: true })
  }, [requestId])

  const decide = (command: Extract<ChatCommand, { kind: "decide" }>) => {
    if (submitted) return
    setSubmitted(true)
    setSendFailed(false)
    if (onDecide(command)) return
    setSubmitted(false)
    setSendFailed(true)
  }

  return { submitted, sendFailed, decide, sectionRef, focusRef }
}

/**
 * A card's two buttons: the one that says no (Deny, or Cancel on a task card), then the one that runs it.
 * `onApprove` sends something other than a plain yes (the rows kept, a second click); `approveDisabled` adds to
 * the lock an answer already sent puts on both.
 */
export function CardActions({
  answer,
  requestId,
  denyLabel = "Deny",
  approveLabel,
  approveDisabled = false,
  onApprove,
}: {
  readonly answer: CardAnswer
  readonly requestId: string
  readonly denyLabel?: string
  readonly approveLabel: ReactNode
  readonly approveDisabled?: boolean
  readonly onApprove?: () => void
}) {
  return (
    <>
      <Button variant="secondary" size="md" disabled={answer.submitted} onClick={() => answer.decide({ kind: "decide", requestId, allow: false })}>
        {denyLabel}
      </Button>
      <Button
        variant="primary"
        size="md"
        disabled={answer.submitted || approveDisabled}
        onClick={onApprove ?? (() => answer.decide({ kind: "decide", requestId, allow: true }))}
      >
        {approveLabel}
      </Button>
    </>
  )
}

export function CardFrame({
  answer,
  requestId,
  title,
  fresh,
  external = false,
  icon,
  subtitle,
  status,
  actions,
  children,
}: {
  readonly answer: CardAnswer
  readonly requestId: string
  readonly title: string
  readonly fresh: boolean
  readonly external?: boolean
  readonly icon: ReactNode
  readonly subtitle: ReactNode
  /** The footer's left side when the answer was sent fine. */
  readonly status?: ReactNode
  readonly actions: ReactNode
  readonly children: ReactNode
}) {
  return (
    <section
      ref={answer.sectionRef}
      tabIndex={-1}
      aria-label={title}
      data-chat-approval-card={requestId}
      data-chat-external-card={external ? "" : undefined}
      className={`overflow-hidden rounded-lg border border-line-strong bg-raised shadow-card outline-none ${fresh ? "chat-enter" : ""}`}
    >
      <header className="grid grid-cols-[16px_1fr] gap-x-2 border-b border-line px-3 py-2.5">
        {icon}
        <p className="min-w-0 text-[13px] leading-snug font-semibold break-words text-ink">{title}</p>
        <p className="col-start-2 mt-0.5 text-xs text-muted">{subtitle}</p>
      </header>
      {children}
      <footer className="flex items-center gap-2 border-t border-line bg-sunken px-3 py-2.5 dark:bg-surface">
        {answer.sendFailed ? (
          <span role="alert" data-chat-approval-error="" className="mr-auto text-xs text-danger">
            Couldn&apos;t send your answer. Try again.
          </span>
        ) : (
          (status ?? <span className="mr-auto" />)
        )}
        {actions}
      </footer>
    </section>
  )
}
