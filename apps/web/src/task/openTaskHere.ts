// Opens a task from a click on its link (a key in markdown, a chip, a parent link, a card off the
// board) or a pick in ⌘K (CEL-144), in the main window, where viewer.ts's `taskOpenFrom` says (CEL-141):
// docked beside its own project's board or list, beside the milestone page or Activity tab you're on, or else in the
// side panel of the page you're on (`?viewer=/THAI/96`), which stays where it was. `comment`: opened
// scrolled to that comment, which flashes once, wherever the task opens.
import { toast } from "@cello/ui"
import type { RegisteredRouter } from "@tanstack/react-router"
import { parseActivitySearch } from "../activity/source.ts"
import { openInPanel } from "../lib/desktop.ts"
import { taskOpenFrom, taskViewerPath } from "../viewer/viewer.ts"
import type { SearchParams } from "../lib/searchParams.ts"

/**
 * When a task created from ⌘K or a milestone's Add a task lands in a hidden column (Backlog, CEL-234),
 * show a quiet toast with an action that opens it.
 */
export const notifyHiddenTaskCreated = (
  task: { readonly key: string },
  status: { readonly name: string; readonly hidden: boolean },
  onOpen: () => void,
): void => {
  if (!status.hidden) return
  toast({
    title: `Created ${task.key} in ${status.name}`,
    action: { label: "Open", onAction: onOpen },
  })
}

export const openTaskHere = (
  router: RegisteredRouter,
  task: { readonly projectKey: string; readonly number: number },
  options?: { readonly comment?: string | undefined },
): void => {
  const { projectKey } = task
  const number = String(task.number)
  const comment = options?.comment
  const at = comment ? { search: { comment } } : {}
  const to = taskOpenFrom(router.state.location.pathname, task)
  switch (to.type) {
    case "board":
      void router.navigate({ to: "/$projectKey/$number", params: { projectKey, number }, ...at })
      return
    case "activity":
      // The Activity tab keeps its filter (`?source=`).
      void router.navigate({
        to: "/$projectKey/activity/$number",
        params: { projectKey, number },
        search: { ...parseActivitySearch(router.state.location.search as SearchParams), ...(comment ? { comment } : {}) },
      })
      return
    case "milestone":
      void router.navigate({ to: "/$projectKey/milestones/$milestoneId/$number", params: { projectKey, milestoneId: to.milestoneId, number }, ...at })
      return
    case "panel":
      openInPanel({ url: taskViewerPath(task, comment) })
  }
}
