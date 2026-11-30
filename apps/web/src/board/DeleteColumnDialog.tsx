// D4 Delete column dialog: shows per-project task counts and a target column picker when tasks
// live in the column, or deletes without a picker when it is empty.
import { describeError } from "@cello/client/commands/describeError"
import type { BoardState } from "@cello/client/sync/applyEvents"
import { columnTaskCounts } from "@cello/client/sync/selectors"
import type { Status } from "@cello/contract/entities"
import { plural } from "@cello/domain/words"
import { useAtomSet } from "@effect/atom-react"
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import { useState, type FormEvent } from "react"
import { Button } from "../components/ui/Button.tsx"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../components/ui/Dialog.tsx"
import { Field } from "../components/ui/Field.tsx"
import { Select } from "../components/ui/Select.tsx"
import { StatusIcon } from "../components/ui/StatusIcon.tsx"
import { commands } from "../lib/cello.ts"
import { defaultDeleteTarget, deleteTaskSummary, isOptimisticStatus } from "./columns.ts"

export function DeleteColumnDialog({
  status,
  onClose,
  board,
  workspaceId,
  liveStatuses,
  onDeleted,
}: {
  status: Status | null
  onClose: () => void
  board: BoardState
  workspaceId: string
  liveStatuses: ReadonlyArray<Status>
  onDeleted?: (statusId: string) => void
}) {
  const remove = useAtomSet(commands.deleteStatus, { mode: "promiseExit" })
  const [lastStatusId, setLastStatusId] = useState<string | null>(status?.id ?? null)
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  // The server found tasks this page hasn't heard of yet (one landed after the dialog opened): ask where to.
  const [needsTarget, setNeedsTarget] = useState(false)

  const currentId = status?.id ?? null
  if (currentId !== lastStatusId) {
    setLastStatusId(currentId)
    setSelectedTarget(null)
    setError(null)
    setPending(false)
    setNeedsTarget(false)
  }

  const workspaceName = board.workspaces[workspaceId]?.name ?? "this workspace"
  const targets = status ? liveStatuses.filter((s) => s.id !== status.id && !isOptimisticStatus(s.id)) : []
  const fallbackTarget = status ? defaultDeleteTarget(liveStatuses, status.id) : undefined
  const effectiveTarget = selectedTarget && targets.some((t) => t.id === selectedTarget) ? selectedTarget : (fallbackTarget?.id ?? null)
  const counts = status ? columnTaskCounts(board, status.id) : []
  const taskSummary = deleteTaskSummary(counts)
  const picking = taskSummary !== null || needsTarget

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!status || pending) return
    if (picking && !effectiveTarget) return
    setPending(true)
    setError(null)
    const exit = await remove({
      id: status.id,
      ...(picking && effectiveTarget ? { moveTo: effectiveTarget } : {}),
    })
    setPending(false)
    if (Exit.isSuccess(exit)) {
      onDeleted?.(status.id)
      onClose()
      return
    }
    const err = Cause.squash(exit.cause)
    if ((err as { _tag?: string })._tag === "Invalid") {
      if ((err as { field?: string }).field === "moveTo") setNeedsTarget(true)
      setError(describeError(err))
    } else {
      // NotFound (already deleted elsewhere) and connection errors are toasted by onError.
      onClose()
    }
  }

  return (
    <Dialog
      open={status !== null}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent size="sm">
        {status ? (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <DialogTitle>Delete {status.name}?</DialogTitle>
              {taskSummary ? (
                <DialogDescription>{taskSummary.summary}</DialogDescription>
              ) : needsTarget ? null : (
                <DialogDescription>
                  No tasks are in {status.name} in any project. It leaves every board in {workspaceName}.
                </DialogDescription>
              )}
            </div>
            {picking ? (
              <>
                <Field label="Move them to" error={error}>
                  <Select
                    variant="boxed"
                    label="Move them to"
                    value={effectiveTarget}
                    options={targets.map((s) => ({
                      value: s.id,
                      label: s.name,
                      icon: <StatusIcon category={s.category} color={s.color} />,
                    }))}
                    onValueChange={(value) => {
                      setSelectedTarget(value)
                      setError(null)
                    }}
                  />
                </Field>
                <p className="text-xs text-muted">
                  {status.name} leaves every board in {workspaceName}. Each task&apos;s history says why it moved.
                </p>
              </>
            ) : error ? (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <DialogClose>Cancel</DialogClose>
              <Button type="submit" variant="danger" disabled={pending || (picking && !effectiveTarget)}>
                {taskSummary ? `Move ${plural(taskSummary.total, "task")} and delete` : needsTarget ? "Move tasks and delete" : "Delete"}
              </Button>
            </div>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
