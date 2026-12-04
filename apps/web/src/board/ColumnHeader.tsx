// Board column header (CEL-234): StatusIcon with kind tooltip, inline rename, task count,
// optional Fold button, the ⋯ column menu (and right-click context trigger), and the + task button.
import { describeError } from "@cello/client/commands/describeError"
import { STATUS_KIND_HINTS, STATUS_KIND_NAMES, STATUS_KINDS, type Status } from "@cello/contract/entities"
import { deleteRefusal, hideRefusal, kindChangeRefusal } from "@cello/domain/status"
import { Button, type createTooltipController, Input, Menu, MenuContent, MenuContextTrigger, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, PALETTE_SWATCHES, TooltipTrigger } from "@cello/ui"
import { useAtomSet } from "@effect/atom-react"
import * as Cause from "effect/Cause"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { CheckIcon, EyeOffIcon, MoreHorizontalIcon, PlusIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { StatusIcon } from "../components/StatusIcon.tsx"
import { commands } from "../lib/cello.ts"
import { isOptimisticStatus, kindName, moveColumnPlacement } from "./columns.ts"

const isStatusKind = Schema.is(Schema.Literals(STATUS_KINDS))

type KindTips = ReturnType<typeof createTooltipController<string>>

export function ColumnHeader({
  status,
  headingId,
  liveStatuses,
  count,
  total,
  canCreateTask,
  kindTips,
  onFold,
  onCreateTask,
  onRequestDelete,
  onAnnounce,
  onHiddenChanged,
  unfolded = [],
}: {
  status: Status
  headingId: string
  liveStatuses: ReadonlyArray<Status>
  count: number
  /** Unfiltered total when a filter is active (not in swimlanes), for "2 / 8". */
  total: number | null
  canCreateTask: boolean
  kindTips: KindTips
  onFold?: () => void
  onCreateTask: () => void
  onRequestDelete: (status: Status) => void
  onAnnounce: (message: string) => void
  onHiddenChanged: (statusId: string, hidden: boolean) => void
  /** The hidden columns shown open, which move among the visible ones. */
  unfolded?: ReadonlyArray<string>
}) {
  const optimistic = isOptimisticStatus(status.id)
  const update = useAtomSet(commands.updateStatus, { mode: "promiseExit" })
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState("")
  const [renameError, setRenameError] = useState<string | null>(null)
  const [savingRename, setSavingRename] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // Tracks whether closing the menu should hand focus back to ⋯, or leave it where Rename / Delete put it.
  const [skipFinalFocus, setSkipFinalFocus] = useState(false)
  // Guards blur after Escape or Enter so cancelling never saves.
  const renameEndedRef = useRef(false)

  useEffect(() => {
    if (!renaming) return
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [renaming])

  const moveLeft = moveColumnPlacement(liveStatuses, status.id, "left", unfolded)
  const moveRight = moveColumnPlacement(liveStatuses, status.id, "right", unfolded)
  // A pending column may still fail, so it can't be what keeps this one on the board.
  const confirmed = liveStatuses.filter((s) => !isOptimisticStatus(s.id))
  const hideRef = status.hidden ? null : hideRefusal(confirmed, status.id, true)
  const delRef = deleteRefusal(confirmed, status.id, null, 0)

  const finishRename = (refocusTrigger: boolean) => {
    renameEndedRef.current = true
    setRenaming(false)
    setRenameError(null)
    if (refocusTrigger) requestAnimationFrame(() => triggerRef.current?.focus())
  }

  const saveRename = async (refocusTrigger: boolean) => {
    if (savingRename || renameEndedRef.current) return
    const trimmed = draft.trim()
    if (trimmed === "" || trimmed === status.name) {
      finishRename(refocusTrigger)
      return
    }
    setSavingRename(true)
    setRenameError(null)
    const exit = await update({ id: status.id, name: trimmed })
    setSavingRename(false)
    if (Exit.isSuccess(exit)) {
      finishRename(refocusTrigger)
      return
    }
    // Only a name error shows here; the command toasts every other one.
    const error = Cause.findErrorOption(exit.cause)
    if (Option.isSome(error) && error.value._tag === "Invalid" && error.value.field === "name") {
      setRenameError(describeError(error.value))
      requestAnimationFrame(() => inputRef.current?.focus())
    } else {
      finishRename(false)
    }
  }

  const runMove = (direction: "left" | "right") => {
    const move = direction === "left" ? moveLeft : moveRight
    if (!move) return
    void update({ id: status.id, ...move.placement })
    onAnnounce(move.announcement)
    requestAnimationFrame(() => triggerRef.current?.focus())
  }

  const headerInner = (
    <>
      <TooltipTrigger controller={kindTips} payload={kindName(status.category)} render={<span className="inline-flex shrink-0 items-center" />}>
        <StatusIcon category={status.category} color={status.color} />
      </TooltipTrigger>
      {renaming ? (
        <>
          <h2 id={headingId} className="sr-only">
            {status.name}
          </h2>
          <div className="min-w-0 flex-1">
            <Input
              ref={inputRef}
              variant="boxed"
              size="sm"
              autoFocus
              aria-label={`Rename ${status.name}`}
              value={draft}
              disabled={savingRename}
              aria-invalid={renameError ? true : undefined}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => {
                setDraft(e.currentTarget.value)
                if (renameError) setRenameError(null)
              }}
              onBlur={() => {
                if (renameEndedRef.current || savingRename) return
                // Leaving a refused name cancels the rename, so the header never stays stuck editing.
                if (renameError === null) void saveRename(false)
                else finishRename(false)
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault()
                  finishRename(true)
                } else if (e.key === "Enter") {
                  e.preventDefault()
                  void saveRename(true)
                }
              }}
            />
          </div>
        </>
      ) : (
        <>
          <h2 id={headingId} className="min-w-0 truncate text-[13px] font-medium">
            {status.name}
          </h2>
          <span
            className="shrink-0 text-[13px] tabular-nums text-muted"
            aria-label={total !== null ? `${count} of ${total} tasks` : `${count} tasks`}
            data-column-count
          >
            {count}
            {total !== null ? <span className="text-faint"> / {total}</span> : null}
          </span>
        </>
      )}
      <span className="ml-auto flex shrink-0 items-center">
        {status.hidden && onFold ? (
          <Button variant="ghost" size="icon" aria-label={`Fold ${status.name}`} onClick={onFold}>
            <EyeOffIcon className="size-3.5" />
          </Button>
        ) : null}
        {optimistic ? null : (
          <MenuTrigger ref={triggerRef} variant="reveal" aria-label={`${status.name} column options`}>
            <MoreHorizontalIcon className="size-3.5" />
          </MenuTrigger>
        )}
        {canCreateTask && !optimistic ? (
          <Button variant="ghost" size="icon" aria-label={`New task in ${status.name}`} data-column-plus onClick={onCreateTask}>
            <PlusIcon className="size-3.5" />
          </Button>
        ) : null}
      </span>
    </>
  )

  if (optimistic) {
    return <header className="group/reveal flex h-10 shrink-0 items-center gap-2 px-3">{headerInner}</header>
  }

  return (
    <>
      <Menu
        onOpenChange={(open) => {
          if (open) setSkipFinalFocus(false)
        }}
        onAction={(value) => {
          if (value === "rename") {
            setSkipFinalFocus(true)
            renameEndedRef.current = false
            setDraft(status.name)
            setRenameError(null)
            setRenaming(true)
          } else if (value === "move-left") {
            runMove("left")
          } else if (value === "move-right") {
            runMove("right")
          } else if (value === "toggle-hidden") {
            const nextHidden = !status.hidden
            onHiddenChanged(status.id, nextHidden)
            void update({ id: status.id, hidden: nextHidden })
          } else if (value === "delete") {
            setSkipFinalFocus(true)
            onRequestDelete(status)
          }
        }}
      >
        <MenuContextTrigger
          disabled={renaming}
          render={<header className="group/reveal flex h-10 shrink-0 items-center gap-2 px-3" />}
        >
          {headerInner}
        </MenuContextTrigger>
        <MenuContent finalFocus={skipFinalFocus ? "none" : () => triggerRef.current}>
          <MenuItem value="rename">Rename</MenuItem>
          <MenuSub>
            <MenuSubTrigger>Colour</MenuSubTrigger>
            <MenuSubContent>
              <MenuRadioGroup
                name="color"
                value={status.color.toLowerCase()}
                onValueChange={(color) => {
                  if (color && color.toLowerCase() !== status.color.toLowerCase()) void update({ id: status.id, color })
                }}
              >
                {PALETTE_SWATCHES.map(({ color, name }) => (
                  <MenuRadioItem key={color} value={color.toLowerCase()} label={name} closeOnSelect>
                    <i aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: color }} />
                    <span className="flex-1">{name}</span>
                    <MenuItemIndicator>
                      <CheckIcon aria-hidden className="size-3.5" />
                    </MenuItemIndicator>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubContent>
          </MenuSub>
          <MenuSub>
            <MenuSubTrigger>Kind</MenuSubTrigger>
            <MenuSubContent size="wide">
              <MenuRadioGroup
                name="kind"
                value={status.category}
                onValueChange={(category) => {
                  if (isStatusKind(category) && category !== status.category) void update({ id: status.id, category })
                }}
              >
                {STATUS_KINDS.map((kind) => {
                  const refusal = kindChangeRefusal(confirmed, status.id, kind)
                  return (
                    <MenuRadioItem
                      key={kind}
                      value={kind}
                      label={STATUS_KIND_NAMES[kind]}
                      disabled={refusal !== null}
                      closeOnSelect
                      layout="detail"
                    >
                      <span className="mt-0.5 flex shrink-0 items-center">
                        <StatusIcon category={kind} color={status.color} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="leading-tight text-ink">{STATUS_KIND_NAMES[kind]}</span>
                        <span className="text-[11px] leading-snug text-muted">{STATUS_KIND_HINTS[kind]}</span>
                        {refusal ? <span className="mt-0.5 text-[11px] leading-snug text-muted">{refusal.reason}</span> : null}
                      </span>
                      <MenuItemIndicator>
                        <CheckIcon aria-hidden className="size-3.5" />
                      </MenuItemIndicator>
                    </MenuRadioItem>
                  )
                })}
              </MenuRadioGroup>
            </MenuSubContent>
          </MenuSub>
          <MenuSeparator />
          <MenuItem value="move-left" disabled={moveLeft === null}>
            Move left
          </MenuItem>
          <MenuItem value="move-right" disabled={moveRight === null}>
            Move right
          </MenuItem>
          <MenuItem
            value="toggle-hidden"
            label={status.hidden ? "Show column" : "Hide column"}
            disabled={hideRef !== null}
            layout={hideRef ? "detail" : "row"}
          >
            {hideRef ? (
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="leading-tight">Hide column</span>
                <span className="mt-0.5 text-[11px] leading-snug text-muted">{hideRef.reason}</span>
              </span>
            ) : status.hidden ? (
              "Show column"
            ) : (
              "Hide column"
            )}
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            value="delete"
            variant="danger"
            label="Delete column…"
            disabled={delRef !== null}
            layout={delRef ? "detail" : "row"}
          >
            {delRef ? (
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="leading-tight">Delete column…</span>
                <span className="mt-0.5 text-[11px] leading-snug text-muted">{delRef.reason}</span>
              </span>
            ) : (
              "Delete column…"
            )}
          </MenuItem>
        </MenuContent>
      </Menu>
      {renameError ? (
        <p role="alert" className="px-3 pb-2 text-xs text-danger">
          {renameError}
        </p>
      ) : null}
    </>
  )
}
