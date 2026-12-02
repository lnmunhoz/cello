// The card for a call to one of the user's MCP servers that doesn't only read (CEL-241): the server, the tool and the
// input as it will be sent, as text. It asks in either approval mode.
import type { ChatCommand, ExternalApproval } from "@cello/domain/chat"
import { Button } from "@cello/ui"
import { PlugIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

export function ExternalApprovalCard({
  card,
  fresh,
  onDecide,
}: {
  readonly card: ExternalApproval
  readonly fresh: boolean
  /** False when the answer couldn't be sent: the card unlocks and says so. */
  readonly onDecide: (command: Extract<ChatCommand, { kind: "decide" }>) => boolean
}) {
  const [submitted, setSubmitted] = useState(false)
  const [sendFailed, setSendFailed] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)

  // As the board's card: it takes focus from the composer or from nowhere, onto itself, where Enter does nothing.
  useEffect(() => {
    const active = document.activeElement
    if (active !== null && active !== document.body && active.closest("[data-chat-composer]") === null) return
    sectionRef.current?.focus({ preventScroll: true })
  }, [card.requestId])

  const decide = (allow: boolean) => {
    if (submitted) return
    setSubmitted(true)
    setSendFailed(false)
    if (onDecide({ kind: "decide", requestId: card.requestId, allow })) return
    setSubmitted(false)
    setSendFailed(true)
  }

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label={card.title}
      data-chat-approval-card={card.requestId}
      data-chat-external-card=""
      className={`overflow-hidden rounded-lg border border-line-strong bg-raised shadow-card outline-none ${fresh ? "chat-enter" : ""}`}
    >
      <header className="grid grid-cols-[16px_1fr] gap-x-2 border-b border-line px-3 py-2.5">
        <PlugIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />
        <p className="min-w-0 text-[13px] leading-snug font-semibold break-words text-ink">{card.title}</p>
        <p className="col-start-2 mt-0.5 text-xs text-muted">
          {card.label !== null ? `${card.label} · ` : ""}Not marked read-only · nothing runs until you choose
        </p>
      </header>
      <div className="px-3 py-2.5">
        <pre
          data-chat-external-input=""
          className="max-h-60 overflow-auto rounded border border-line bg-sunken px-2 py-1.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-ink dark:bg-surface"
        >
          {card.input}
        </pre>
        {card.truncated ? (
          <p data-chat-external-truncated="" className="mt-1.5 text-xs text-muted">
            Cut short here; the call sends all of it.
          </p>
        ) : null}
      </div>
      <footer className="flex items-center gap-2 border-t border-line bg-sunken px-3 py-2.5 dark:bg-surface">
        {sendFailed ? (
          <span role="alert" data-chat-approval-error="" className="mr-auto text-xs text-danger">
            Couldn&apos;t send your answer. Try again.
          </span>
        ) : (
          <span className="mr-auto" />
        )}
        <Button variant="secondary" size="md" disabled={submitted} onClick={() => decide(false)}>
          Deny
        </Button>
        <Button variant="primary" size="md" disabled={submitted} onClick={() => decide(true)}>
          Run {card.tool}
        </Button>
      </footer>
    </section>
  )
}
