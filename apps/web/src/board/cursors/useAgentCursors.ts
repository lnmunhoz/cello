// Wires the board to the animator: the synced state's event batches in, the board's settings and
// Lucas's drags through.
import type { Synced } from "@cello/client/sync/follow"
import { useAtomSubscribe } from "@effect/atom-react"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import { useEffect } from "react"
import { syncedAtom } from "../../lib/cello.ts"
import { useMediaQuery } from "../../lib/hooks.ts"
import { animator } from "./animator.ts"
import { useAgentCursorsShown } from "./settings.ts"

/** Stable, so the subscription isn't renewed on every render. Runs before React renders the batch. */
const receive = (result: AsyncResult.AsyncResult<Synced, unknown>) => {
  if (AsyncResult.isSuccess(result)) animator.receive(result.value)
}

/** Agent cursors on the board of `projectId`, while it's on screen. */
export function useAgentCursors(projectId: string) {
  const enabled = useAgentCursorsShown()
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)")
  useAtomSubscribe(syncedAtom, receive, { immediate: true })
  useEffect(() => {
    animator.attach({ projectId, enabled, reduced })
  }, [projectId, enabled, reduced])
  useEffect(() => () => animator.detach(), [])
}
