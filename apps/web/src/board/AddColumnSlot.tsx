// D1 "+ Column": a quiet ghost button after the last visible column that opens into a
// column-shaped slot with a focused name input and Active kind icon.
import { describeError } from "@cello/client/commands/describeError"
import type { Status } from "@cello/contract/entities"
import { useAtomSet } from "@effect/atom-react"
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import { PlusIcon } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "../components/ui/Button.tsx"
import { Input } from "../components/ui/Input.tsx"
import { StatusIcon } from "../components/ui/StatusIcon.tsx"
import { commands } from "../lib/cello.ts"
import { newColumnPlacement, nextColumnColor } from "./columns.ts"

export function AddColumnSlot({
  workspaceId,
  liveStatuses,
}: {
  workspaceId: string
  liveStatuses: ReadonlyArray<Status>
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const create = useAtomSet(commands.createStatus, { mode: "promiseExit" })

  const close = (refocusButton: boolean) => {
    setOpen(false)
    setName("")
    setError(null)
    if (refocusButton) requestAnimationFrame(() => buttonRef.current?.focus())
  }

  const submit = async () => {
    const trimmed = name.trim()
    if (trimmed === "" || pending) return
    setPending(true)
    setError(null)
    const exit = await create({
      workspaceId,
      name: trimmed,
      color: nextColumnColor(liveStatuses),
      category: "started",
      hidden: false,
      ...newColumnPlacement(liveStatuses),
    })
    setPending(false)
    if (Exit.isSuccess(exit)) {
      close(false)
      return
    }
    // Only a name error shows here; the command toasts every other one.
    const err = Cause.squash(exit.cause) as { _tag?: string; field?: string }
    if (err._tag === "Invalid" && err.field === "name") {
      setError(describeError(err))
      requestAnimationFrame(() => inputRef.current?.focus())
    } else {
      close(false)
    }
  }

  if (!open) {
    return (
      <div className="flex shrink-0 items-start pt-1">
        <Button
          ref={buttonRef}
          variant="ghost"
          aria-label="Add column"
          onClick={() => {
            setName("")
            setError(null)
            setOpen(true)
          }}
        >
          <PlusIcon aria-hidden className="size-3.5" />
          Column
        </Button>
      </div>
    )
  }

  const color = nextColumnColor(liveStatuses)
  return (
    <div data-add-column-slot className="flex w-[300px] shrink-0 flex-col rounded-lg bg-sunken">
      <div className="flex h-10 items-center gap-2 px-3">
        <StatusIcon category="started" color={color} />
        <div className="min-w-0 flex-1">
          <Input
            ref={inputRef}
            variant="boxed"
            size="sm"
            autoFocus
            aria-label="New column name"
            placeholder="Column name"
            value={name}
            disabled={pending}
            aria-invalid={error ? true : undefined}
            onChange={(e) => {
              setName(e.currentTarget.value)
              if (error) setError(null)
            }}
            onBlur={() => {
              if (!pending && name.trim() === "") close(false)
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault()
                close(true)
              } else if (e.key === "Enter") {
                e.preventDefault()
                void submit()
              }
            }}
          />
        </div>
      </div>
      {error ? (
        <p role="alert" className="px-3 pb-2 text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
