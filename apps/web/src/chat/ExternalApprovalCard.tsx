// The card for a call to one of the user's MCP servers (CEL-241): the server, the tool and the input as it will be
// sent, as text, with what doesn't show written out by the child. Ask and Auto show it alike; Full access (CEL-257)
// shows none. A long input shows its start and its end until opened, and runs only once opened; one longer than the
// card was sent runs only with a second click that says so. "Always run it without asking" (CEL-253) sends `allowMcpTool` with the run, and the
// app asks in its own dialog before saving it; only a plain tool name, in an app that knows it, offers it.
import type { ChatCommand, ExternalApproval } from "@cello/domain/chat"
import { isAllowableTool, MAX_CARD_INPUT } from "@cello/domain/chat"
import { TOOLS_FEATURE } from "@cello/domain/chatFeatures"
import { Button, Checkbox } from "@cello/ui"
import { PlugIcon } from "lucide-react"
import { useState } from "react"
import { externalInputView } from "./approval.ts"
import { CardActions, CardFrame, useCardAnswer } from "./CardFrame.tsx"
import { chatCommand } from "./chatAtom.ts"

/** What the tool says of itself, as the card's line under its title. */
const MARKED: Readonly<Record<ExternalApproval["annotation"], string>> = {
  "read-only": "The server marks it read-only",
  destructive: "The server marks it destructive",
  none: "Not marked read-only",
}

const count = (n: number) => n.toLocaleString("en-US")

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
  const answer = useCardAnswer(card.requestId, onDecide)
  const [open, setOpen] = useState(false)
  const [sure, setSure] = useState(false)
  const [always, setAlways] = useState(false)
  const canAllow = window.celloDesktop?.chat?.features?.includes(TOOLS_FEATURE) === true && isAllowableTool(card.tool)
  const whole = card.tail === null
  const long = card.length > MAX_CARD_INPUT
  const view = externalInputView(card, open)
  // All of it has to be read before it runs; past what the card got, a second click says it runs unseen.
  const runnable = !long || !whole || open
  const run = () => {
    if (!whole && !sure) return setSure(true)
    answer.decide({ kind: "decide", requestId: card.requestId, allow: true })
    if (always && canAllow) chatCommand({ kind: "allowMcpTool", server: card.server, tool: card.tool, on: true })
  }

  return (
    <CardFrame
      answer={answer}
      requestId={card.requestId}
      title={card.title}
      fresh={fresh}
      external
      icon={<PlugIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />}
      subtitle={`${MARKED[card.annotation]} · nothing runs until you choose`}
      actions={
        <CardActions
          answer={answer}
          requestId={card.requestId}
          approveLabel={sure ? "Run without seeing all of it" : `Run ${card.tool}`}
          approveDisabled={!runnable}
          onApprove={run}
        />
      }
    >
      <div className="px-3 py-2.5">
        {card.label !== null ? (
          <p data-chat-external-label="" className="mb-1.5 text-xs break-words text-muted">
            The server calls this: {card.label}
          </p>
        ) : null}
        <pre
          data-chat-external-input=""
          className="max-h-60 overflow-auto rounded border border-line bg-sunken px-2 py-1.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-ink dark:bg-surface"
        >
          {view.start}
          {view.hidden > 0 ? (
            <span data-chat-external-gap="" className="text-muted">
              {`\n⋯ ${count(view.hidden)} more characters ⋯\n`}
            </span>
          ) : null}
          {view.end}
        </pre>
        {long ? (
          <div data-chat-external-size="" className="mt-1.5 flex items-center gap-2 text-xs text-muted">
            <p className="min-w-0 flex-1">
              {!whole
                ? `${count(card.length)} characters. The card got only their start and their end; the call sends all of them.`
                : open
                  ? `${count(card.length)} characters.`
                  : `${count(card.length)} characters. Show all of them to run it.`}
            </p>
            {open ? null : (
              <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
                {whole ? "Show all" : "Show more"}
              </Button>
            )}
          </div>
        ) : null}
        {canAllow ? (
          <label data-chat-external-always="" className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-muted">
            <Checkbox size="sm" checked={always} disabled={answer.submitted} onCheckedChange={(next) => setAlways(next === true)} />
            <span className="min-w-0 break-words">Always run {card.tool} without asking</span>
          </label>
        ) : null}
      </div>
    </CardFrame>
  )
}
