// The card for a write that has no card of its own (CEL-244): the action, a line per field as it will be sent, and
// Approve or Deny. In ask mode every such write shows one; in auto mode a write runs at once and only a destructive
// call shows it.
import type { BoardApproval, ChatCommand } from "@cello/domain/chat"
import { Button } from "@cello/ui"
import { PencilIcon } from "lucide-react"
import { ChangeLine } from "./ApprovalCard.tsx"
import { CardFrame, useCardAnswer } from "./CardFrame.tsx"

export function PlainApprovalCard({
  card,
  fresh,
  onDecide,
}: {
  readonly card: BoardApproval
  readonly fresh: boolean
  /** False when the answer couldn't be sent: the card unlocks and says so. */
  readonly onDecide: (command: Extract<ChatCommand, { kind: "decide" }>) => boolean
}) {
  const answer = useCardAnswer(card.requestId, onDecide)
  const changes = card.rows.flatMap((row) => row.changes)

  return (
    <CardFrame
      answer={answer}
      requestId={card.requestId}
      title={card.title}
      fresh={fresh}
      icon={<PencilIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent" />}
      subtitle="Nothing changes until you choose"
      actions={
        <>
          <Button variant="secondary" size="md" disabled={answer.submitted} onClick={() => answer.decide({ kind: "decide", requestId: card.requestId, allow: false })}>
            Deny
          </Button>
          <Button variant="primary" size="md" disabled={answer.submitted} onClick={() => answer.decide({ kind: "decide", requestId: card.requestId, allow: true })}>
            Approve
          </Button>
        </>
      }
    >
      <div data-chat-plain-fields="" className="flex max-h-80 flex-col gap-1.5 overflow-y-auto px-3 py-2.5">
        {changes.map((change, idx) => (
          <ChangeLine key={`${change.field}-${idx}`} change={change} statuses={[]} checked />
        ))}
      </div>
    </CardFrame>
  )
}
