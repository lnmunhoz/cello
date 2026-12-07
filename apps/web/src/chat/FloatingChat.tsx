// Settings → Labs → Floating chat (CEL-252): on a board page the chat floats over the board instead of taking a
// column. Folded, it is a bar at the bottom centre; open, the same ChatPanel as a card above where the bar was.
import { Button, formatShortcut } from "@cello/ui"
import { useChatWaiting } from "./chatAtom.ts"
import { ChatMark } from "./ChatMark.tsx"
import { ChatPanel } from "./ChatPanel.tsx"
import { CHAT_SHORTCUT, CHAT_WIDTH } from "./panelState.ts"

/** The bar, or the open thread, laid over the board's grid cell by ProjectLayout. The board stays usable around it. */
export function FloatingChat({
  routeProjectKey,
  open,
  slideIn,
  onSlid,
  onOpen,
  onClose,
}: {
  readonly routeProjectKey: string
  readonly open: boolean
  readonly slideIn: boolean
  readonly onSlid: () => void
  readonly onOpen: () => void
  readonly onClose: () => void
}) {
  const waiting = useChatWaiting()
  return (
    <div data-floating-chat="" className="pointer-events-none z-20 col-start-(--board-column) row-start-3 flex min-h-0 min-w-0 items-end justify-center px-4 pt-4 pb-4">
      {open ? (
        <ChatPanel
          floating
          routeProjectKey={routeProjectKey}
          side="left"
          width={CHAT_WIDTH.initial}
          rule={CHAT_WIDTH}
          onResize={() => {}}
          slideIn={slideIn}
          onSlid={onSlid}
          onClose={onClose}
        />
      ) : (
        <div className="pointer-events-auto w-full max-w-md">
          <Button variant="dock" size="dock" aria-label="Open Cello chat" tooltip="Open chat" shortcut={CHAT_SHORTCUT} onClick={onOpen}>
            <ChatMark size={16} />
            <span className="min-w-0 flex-1 truncate text-left">Ask about the board, or say what to change</span>
            {waiting ? <span aria-label="Chat is waiting for you" className="size-2 rounded-full bg-idle" /> : null}
            <kbd className="rounded border border-line-strong px-1.5 font-sans text-[11px] text-muted">{formatShortcut(CHAT_SHORTCUT)}</kbd>
          </Button>
        </div>
      )}
    </div>
  )
}
