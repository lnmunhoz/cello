import { Button } from "@cello/ui"
import { ArrowRightIcon } from "lucide-react"

/** "Go to <label>": what a chat turn made, offered instead of opening it (CEL-254). Its parent places it. */
export function GoToPill({ label, onGo }: { readonly label: string; readonly onGo: () => void }) {
  return (
    <div data-chat-follow-pill="" className="max-w-full">
      <Button variant="secondary" size="sm" onClick={onGo}>
        <span className="truncate">Go to {label}</span>
        <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
      </Button>
    </div>
  )
}
