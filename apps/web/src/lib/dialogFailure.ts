// A dialog shows its failed save under its field. One closed while the save was pending has nowhere to show it,
// so the same sentence goes to a toast instead (the dialogs run the commands' `.inline` twins, which don't toast).
import { toast } from "@cello/ui"
import { useEffect, useRef } from "react"

/** Shows `message` with `showInline` while `open.current`, else as an error toast. */
export const reportFailure = (open: { readonly current: boolean }, showInline: (message: string) => void, message: string) => {
  if (open.current) showInline(message)
  else toast.error(message)
}

/** A dialog's failure reporter: inline while `open`, a toast once it has closed. */
export const useFailureReport = (open: boolean, showInline: (message: string) => void) => {
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])
  return (message: string) => reportFailure(openRef, showInline, message)
}
