// A dialog shows its failed save under its field. One closed while the save was pending has nowhere to show it,
// so the same sentence goes to a toast instead (the dialogs run the commands' `.inline` twins, which don't toast).
// A failure belongs to the opening that submitted it: one that comes back after the dialog closed, went away with
// its page, or was closed and opened again toasts, so a fresh dialog never shows an older save's error.
import { toast } from "@cello/ui"
import { useEffect, useRef } from "react"

/** One showing of a dialog, from opening until it closes or unmounts; `current` is whether it still shows. */
export interface Opening {
  current: boolean
}

/** Shows `message` with `showInline` while `open.current`, else as an error toast. */
export const reportFailure = (open: { readonly current: boolean }, showInline: (message: string) => void, message: string) => {
  if (open.current) showInline(message)
  else toast.error(message)
}

/** The opening once the dialog is shown `open`: closing ends this one, opening after that starts a new one. */
export const follow = (opening: Opening, open: boolean): Opening => {
  if (!open) {
    opening.current = false
    return opening
  }
  return opening.current ? opening : { current: true }
}

/**
 * A dialog's failure reporter. Call it as a save starts; the function it returns shows that save's failure inline
 * while the same opening still shows, else as a toast.
 */
export const useFailureReport = (open: boolean, showInline: (message: string) => void) => {
  const opening = useRef<Opening>({ current: open })
  useEffect(() => {
    opening.current = follow(opening.current, open)
    // Runs when `open` turns false and on unmount, which ends the opening too.
    return () => {
      opening.current = follow(opening.current, false)
    }
  }, [open])
  return () => {
    const submittedIn = opening.current
    return (message: string) => reportFailure(submittedIn, showInline, message)
  }
}
