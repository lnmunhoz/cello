// The card for a write that has no card of its own (CEL-244): the action, a line per field as it will be sent, and
// Approve or Deny. In ask mode every such write shows one; in auto mode a write runs at once and only a destructive
// call shows it; in Full access none does.
import type { BoardApproval, ChatCommand } from "@cello/domain/chat"
import { PencilIcon } from "lucide-react"
import { ChangeLine } from "./ApprovalCard.tsx"
import { CardActions, CardFrame, useCardAnswer } from "./CardFrame.tsx"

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
      actions={<CardActions answer={answer} requestId={card.requestId} approveLabel="Approve" />}
    >
      <div data-chat-plain-fields="" className="flex max-h-80 flex-col gap-1.5 overflow-y-auto px-3 py-2.5">
        {changes.map((change, idx) => (
          <ChangeLine key={`${change.field}-${idx}`} change={change} statuses={[]} checked />
        ))}
      </div>
    </CardFrame>
  )
}
