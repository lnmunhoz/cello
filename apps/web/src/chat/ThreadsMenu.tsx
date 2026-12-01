// The panel header's threads popover (CEL-153): find a thread, New chat, and one flat "Recent threads"
// list (newest first, title + relative time). Hover or focus reveals inline pencil rename and immediate
// trash delete on each row.
import { MAX_TITLE, type ChatState } from "@cello/domain/chat"
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, MessageSquareIcon, PencilIcon, SquarePenIcon, Trash2Icon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Button } from "../components/ui/Button.tsx"
import { Input, SearchInput } from "../components/ui/Input.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/Popover.tsx"
import { relativeTime } from "../lib/format.ts"
import { useNow } from "../lib/useNow.ts"
import { currentThreadTitle, filterThreads, nextThreadTitle } from "./panelState.ts"

export function ThreadsMenu({
  state,
  variant = "panel",
  onOpenMenu,
  onNewChat,
  onOpenThread,
  onRenameThread,
  onDeleteThread,
  onAllThreads,
}: {
  readonly state: ChatState
  readonly variant?: "panel" | "breadcrumb"
  readonly onOpenMenu: () => void
  readonly onNewChat: () => void
  readonly onOpenThread: (sessionId: string) => void
  readonly onRenameThread: (sessionId: string, title: string) => void
  readonly onDeleteThread: (sessionId: string) => void
  readonly onAllThreads?: (() => void) | undefined
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState("")
  const [focusTarget, setFocusTarget] = useState<string | "filter" | null>(null)
  const filterInputRef = useRef<HTMLInputElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  // Guards blur after Enter or Escape so cancelling never saves and Enter never saves twice.
  const renameEndedRef = useRef(false)
  const now = useNow()

  const title = currentThreadTitle(state)
  const filtered = filterThreads(state.threads, query)

  useEffect(() => {
    if (renamingId !== null) {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    }
  }, [renamingId])

  useEffect(() => {
    if (renamingId !== null || focusTarget === null) return
    const target =
      focusTarget === "filter" ? filterInputRef.current : (rowRefs.current.get(focusTarget) ?? filterInputRef.current)
    target?.focus()
    setFocusTarget(null)
  }, [renamingId, focusTarget])

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    setFocusTarget(null)
    if (next) {
      setQuery("")
      setRenamingId(null)
      onOpenMenu()
    }
  }

  const startRename = (sessionId: string, current: string) => {
    renameEndedRef.current = false
    setFocusTarget(null)
    setRenamingId(sessionId)
    setDraftTitle(current)
  }

  const cancelRename = (sessionId: string) => {
    renameEndedRef.current = true
    setRenamingId(null)
    setFocusTarget(sessionId)
  }

  const commitRename = (sessionId: string, original: string, restoreFocus = false) => {
    if (renameEndedRef.current) return
    renameEndedRef.current = true
    setRenamingId(null)
    if (restoreFocus) setFocusTarget(sessionId)
    const next = nextThreadTitle(draftTitle, original)
    if (next !== null) onRenameThread(sessionId, next)
  }

  const handleDelete = (sessionId: string) => {
    const index = filtered.findIndex((t) => t.sessionId === sessionId)
    const nextRow = filtered[index + 1] ?? filtered[index - 1]
    onDeleteThread(sessionId)
    const target = nextRow ? (rowRefs.current.get(nextRow.sessionId) ?? filterInputRef.current) : filterInputRef.current
    target?.focus()
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        variant={variant === "breadcrumb" ? "threadInline" : "thread"}
        aria-label={`Threads: ${title}`}
        data-chat-threads-trigger=""
      >
        {variant === "panel" ? <span aria-hidden className="text-faint">/</span> : null}
        <span className="min-w-0 truncate">{title}</span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-faint" />
      </PopoverTrigger>
      <PopoverContent size="menu" align="start" data-chat-threads-menu="">
        <div className="mb-1 border-b border-line pb-1">
          <SearchInput
            ref={filterInputRef}
            variant="bare"
            size="md"
            aria-label="Find a thread"
            placeholder="Find a thread"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
        <Button
          variant="row"
          size="row"
          onClick={() => {
            setOpen(false)
            onNewChat()
          }}
        >
          <SquarePenIcon aria-hidden className="size-3.5 shrink-0 text-muted" />
          <span>New chat</span>
        </Button>

        <div className="px-2 pt-2 pb-1 text-xs font-medium text-muted">Recent threads</div>
        <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto" role="list" aria-label="Recent threads">
          {state.threads.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted">No threads yet.</p>
          ) : filtered.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted">No matching threads.</p>
          ) : (
            filtered.map((thread) => {
              const active = thread.sessionId === state.sessionId
              const editing = renamingId === thread.sessionId
              return (
                <div
                  key={thread.sessionId}
                  role="listitem"
                  data-chat-thread-row={thread.sessionId}
                  className="group/row flex items-center gap-1 rounded-md px-2 py-1.5 hover:bg-hover focus-within:bg-hover"
                >
                  {editing ? (
                    <div className="min-w-0 flex-1">
                      <Input
                        ref={renameInputRef}
                        size="sm"
                        aria-label={`Rename ${thread.title}`}
                        value={draftTitle}
                        maxLength={MAX_TITLE}
                        onChange={(e) => setDraftTitle(e.currentTarget.value)}
                        onBlur={() => commitRename(thread.sessionId, thread.title)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return
                          if (e.key === "Enter") {
                            e.preventDefault()
                            commitRename(thread.sessionId, thread.title, true)
                          } else if (e.key === "Escape") {
                            e.preventDefault()
                            e.stopPropagation()
                            cancelRename(thread.sessionId)
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <>
                      <button
                        ref={(el) => {
                          if (el) rowRefs.current.set(thread.sessionId, el)
                          else rowRefs.current.delete(thread.sessionId)
                        }}
                        type="button"
                        onClick={() => {
                          setOpen(false)
                          onOpenThread(thread.sessionId)
                        }}
                        className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="block truncate text-[13px] font-medium text-ink">{thread.title}</span>
                        <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted tabular-nums">
                          <span>{relativeTime(thread.updatedAt, now)}</span>
                          {active && state.openCard !== null ? (
                            <span
                              data-chat-thread-waiting=""
                              className="inline-flex h-[18px] items-center rounded-full bg-accent/12 px-1.5 text-[11px] font-medium text-accent"
                            >
                              Waiting for you
                            </span>
                          ) : null}
                        </span>
                      </button>
                      <div className="relative flex shrink-0 items-center">
                        {active ? (
                          <CheckIcon
                            aria-hidden
                            className="pointer-events-none mr-1 size-3.5 text-muted group-hover/row:hidden group-focus-within/row:hidden"
                          />
                        ) : null}
                        <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-(--motion-fast) ease-motion-out group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Rename ${thread.title}`}
                            title="Rename"
                            onClick={(e) => {
                              e.stopPropagation()
                              startRename(thread.sessionId, thread.title)
                            }}
                          >
                            <PencilIcon className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Delete ${thread.title}`}
                            title="Delete"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleDelete(thread.sessionId)
                            }}
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )
            })
          )}
        </div>
        {onAllThreads ? (
          <div className="mt-1 border-t border-line pt-1">
            <Button
              variant="row"
              size="row"
              onClick={() => {
                setOpen(false)
                onAllThreads()
              }}
            >
              <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 text-left">All threads in Chat home</span>
              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
