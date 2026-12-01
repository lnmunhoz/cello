// The chat composer (CEL-153): bordered input box with project picker (defaulting to the board page's
// project, plus "All projects"), optional open-task context chip, and Send / Stop button swap.
import type { Project } from "@cello/contract/entities"
import { MAX_MESSAGE } from "@cello/domain/chat"
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, LayoutGridIcon, XIcon } from "lucide-react"
import { type RefObject, useEffect, useRef } from "react"
import { Button } from "../components/ui/Button.tsx"
import { Textarea } from "../components/ui/Input.tsx"
import {
  Menu,
  MenuContent,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/Menu.tsx"
import { ProjectDot } from "../components/ui/ProjectDot.tsx"

const ALL_PROJECTS = "__all__"

export function ChatComposer({
  draft,
  onDraftChange,
  textareaRef,
  projects,
  projectKey,
  onProjectKeyChange,
  taskKey,
  onDismissTask,
  running,
  cardOpen = false,
  disabled,
  showHint,
  size = "panel",
  placeholder = "Ask about the board, or say what to change",
  onSend,
  onStop,
}: {
  readonly draft: string
  readonly onDraftChange: (value: string) => void
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>
  readonly projects: ReadonlyArray<Project>
  /** Picked project key (defaulting to the board page's project, or following writes in Chat home); null means All projects. */
  readonly projectKey: string | null
  readonly onProjectKeyChange: (key: string | null) => void
  /** Task currently open in the viewer or task panel, if not dismissed. */
  readonly taskKey: string | null
  readonly onDismissTask: () => void
  readonly running: boolean
  readonly cardOpen?: boolean
  readonly disabled: boolean
  readonly showHint: boolean
  readonly size?: "panel" | "home" | "centered"
  readonly placeholder?: string
  readonly onSend: () => void
  readonly onStop: () => void
}) {
  const picked = projectKey === null ? undefined : projects.find((p) => p.key.toUpperCase() === projectKey.toUpperCase())
  const canSend = !disabled && !running && !cardOpen && draft.trim() !== ""

  // Approve or Cancel removes the card and the focus with it: give it back to the input. Only when focus fell to
  // the page; someone who moved on to the board keeps their place.
  const hadCard = useRef(cardOpen)
  useEffect(() => {
    const decided = hadCard.current && !cardOpen
    hadCard.current = cardOpen
    if (!decided) return
    const active = document.activeElement
    if (active === null || active === document.body) textareaRef.current?.focus({ preventScroll: true })
  }, [cardOpen, textareaRef])

  const wrapClass =
    size === "home"
      ? "shrink-0"
      : size === "centered"
        ? "mx-auto w-full max-w-[700px] shrink-0 px-6 pt-2 pb-4"
        : "shrink-0 px-3 pt-2 pb-3"

  return (
    <div className={wrapClass}>
      <div
        data-chat-composer=""
        className={`flex flex-col rounded-lg border border-line-strong bg-raised transition-colors focus-within:border-accent focus-within:ring-1 focus-within:ring-accent ${disabled ? "opacity-50" : ""}`}
      >
        <Textarea
          ref={textareaRef}
          variant={size === "home" ? "composerLg" : "composer"}
          rows={size === "home" ? 3 : 2}
          aria-label="Message Cello chat"
          placeholder={placeholder}
          maxLength={MAX_MESSAGE}
          disabled={disabled}
          value={draft}
          onChange={(e) => onDraftChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (canSend) onSend()
            }
          }}
        />
        <div className={size === "home" ? "flex items-center gap-1.5 px-2.5 pt-1.5 pb-2" : "flex items-center gap-1.5 px-2 pt-1 pb-1.5"}>
          <Menu>
            <MenuTrigger
              variant="scope"
              disabled={disabled}
              aria-label={`Project scope: ${picked ? picked.name : "All projects"}`}
              data-chat-project-picker=""
            >
              {picked ? (
                <>
                  <ProjectDot color={picked.color} size="sm" />
                  <span className="max-w-36 truncate">{picked.name}</span>
                </>
              ) : (
                <>
                  <LayoutGridIcon aria-hidden className="size-3 shrink-0" />
                  <span>All projects</span>
                </>
              )}
              <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-faint" />
            </MenuTrigger>
            <MenuContent side="top" align="start">
              <MenuRadioGroup
                value={picked ? picked.key : ALL_PROJECTS}
                onValueChange={(value) => onProjectKeyChange(value === ALL_PROJECTS ? null : String(value))}
              >
                {projects.map((p) => (
                  <MenuRadioItem key={p.id} value={p.key} closeOnSelect>
                    <ProjectDot color={p.color} size="sm" />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <MenuItemIndicator>
                      <CheckIcon className="size-3.5" />
                    </MenuItemIndicator>
                  </MenuRadioItem>
                ))}
                {projects.length > 0 ? <MenuSeparator /> : null}
                <MenuRadioItem value={ALL_PROJECTS} closeOnSelect>
                  <LayoutGridIcon aria-hidden className="size-3.5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1 truncate">All projects</span>
                  <MenuItemIndicator>
                    <CheckIcon className="size-3.5" />
                  </MenuItemIndicator>
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuContent>
          </Menu>

          {taskKey ? (
            <span
              data-chat-task-chip={taskKey}
              className="inline-flex h-[22px] min-w-0 shrink items-center gap-1 rounded-full border border-line pr-1 pl-2 text-xs whitespace-nowrap text-muted tabular-nums"
            >
              <span className="truncate">{taskKey}</span>
              <button
                type="button"
                aria-label={`Remove ${taskKey} from context`}
                onClick={onDismissTask}
                disabled={disabled}
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-faint outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </span>
          ) : null}

          <div className="ml-auto flex items-center">
            {running ? (
              <Button variant="secondary" size="sm" aria-label="Stop" onClick={onStop}>
                <span aria-hidden className="size-2 rounded-[1.5px] bg-current" />
                Stop
              </Button>
            ) : (
              <Button variant="primary" size="iconMd" aria-label="Send" title="Send" disabled={!canSend} onClick={onSend}>
                <ArrowUpIcon className="size-4" />
              </Button>
            )}
          </div>
        </div>
      </div>
      {cardOpen ? (
        <p data-chat-card-hint="" className="mt-1.5 px-1 text-[11px] text-muted">
          Approve or cancel the card above first.
        </p>
      ) : showHint ? (
        <p className="mt-1.5 px-1 text-[11px] text-muted">Enter to send · Shift+Enter for a new line</p>
      ) : null}
    </div>
  )
}
