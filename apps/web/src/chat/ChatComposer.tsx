// The chat composer (CEL-153): bordered input box with project picker (defaulting to the board page's
// project, plus "All projects"), the approval mode menu, the model and effort picker, optional open-task context chip,
// and Send / Stop button swap. Files (CEL-245) are pasted into it, dropped on it or picked with the paperclip.
import type { Project } from "@cello/contract/entities"
import { isApprovalMode, isChatEffort, isChatModel, MAX_MESSAGE, type ApprovalMode, type ChatEffort, type ChatModel } from "@cello/domain/chat"
import { Button, Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger, ProjectDot, type TextEditorAdapter, Textarea, textFieldAdapter, TriggerMenu, TriggerMenuContent, TriggerMenuEmpty, TriggerMenuItem, TriggerMenuList, TriggerMenuStatus, variants } from "@cello/ui"
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, FileTextIcon, HandIcon, LayoutGridIcon, MilestoneIcon, PaperclipIcon, ShieldOffIcon, ZapIcon } from "lucide-react"
import { type DragEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react"
import { ComposerFiles, RemovableChip } from "./ChatFileChips.tsx"
import { type ChatFiles, messageText } from "./chatFiles.ts"
import { APPROVAL_MODES, offeredModes } from "./approval.ts"
import { useBoard } from "../lib/hooks.ts"
import { matchMentions, MENTION_QUERY, mentionTasksOf, mentionText } from "./taskMentions.ts"
import { CHAT_EFFORTS, CHAT_MODELS, modelLabel } from "./model.ts"

const ALL_PROJECTS = "__all__"

/** Each approval mode's mark, in the trigger and its menu: Full access in the warning tone, so it's always seen to be on. */
const MODE_ICONS: Readonly<Record<ApprovalMode, ReactNode>> = {
  ask: <HandIcon aria-hidden className="size-3 shrink-0" />,
  auto: <ZapIcon aria-hidden className="size-3 shrink-0 text-accent" />,
  full: <ShieldOffIcon aria-hidden className="size-3 shrink-0 text-idle" />,
}

type ComposerSize = "panel" | "home" | "centered"

/** Where the composer sits: the docked panel, Chat home's centered box, or under the centered thread's measure. */
const wrapLook = variants(
  "shrink-0",
  { size: { panel: "px-3 pt-2 pb-3", home: "", centered: "mx-auto w-full max-w-[700px] px-6 pt-2 pb-4" } },
  { size: "panel" },
)
const toolbarLook = variants(
  "flex items-center gap-1.5",
  { size: { panel: "px-2 pt-1 pb-1.5", home: "px-2.5 pt-1.5 pb-2", centered: "px-2 pt-1 pb-1.5" } },
  { size: "panel" },
)
const TEXTAREA = {
  panel: { variant: "composer", rows: 2 },
  home: { variant: "composerLg", rows: 3 },
  centered: { variant: "composer", rows: 2 },
} as const satisfies Record<ComposerSize, { variant: "composer" | "composerLg"; rows: number }>

export function ChatComposer({
  draft,
  onDraftChange,
  textareaRef,
  projects,
  projectKey,
  onProjectKeyChange,
  taskKey,
  onDismissTask,
  page = null,
  onDismissPage = () => {},
  running,
  cardOpen = false,
  notice = null,
  disabled,
  showHint,
  size = "panel",
  approvalMode,
  onApprovalModeChange,
  model,
  effort,
  onModelChange,
  placeholder = "Ask about the board, or say what to change",
  files,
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
  /** The milestone or doc page it's sent from (CEL-252), by its name, if not dismissed. */
  readonly page?: { readonly kind: "milestone" | "doc"; readonly label: string } | null
  readonly onDismissPage?: () => void
  readonly running: boolean
  readonly cardOpen?: boolean
  /** Why Send waits, in place of the hint (Chat home while another thread is busy); typing stays open. */
  readonly notice?: ReactNode
  readonly disabled: boolean
  readonly showHint: boolean
  readonly size?: ComposerSize
  /** Ask: every change shows a card. Auto: changes apply at once; an archive or a delete still asks. Full access: nothing asks. Shift+Tab switches Ask and Auto. */
  readonly approvalMode: ApprovalMode
  readonly onApprovalModeChange: (mode: ApprovalMode) => void
  /** What the next message runs on; a reply already running keeps its own. */
  readonly model: ChatModel
  readonly effort: ChatEffort
  readonly onModelChange: (model: ChatModel, effort: ChatEffort) => void
  readonly placeholder?: string
  /** The files for the next message (CEL-245); left out, or an app that can't take them, and none can be added. */
  readonly files?: ChatFiles
  readonly onSend: () => void
  readonly onStop: () => void
}) {
  const picked = projectKey === null ? undefined : projects.find((p) => p.key.toUpperCase() === projectKey.toUpperCase())
  const mode = APPROVAL_MODES[approvalMode]
  const canSend = !disabled && !running && !cardOpen && notice === null && messageText(draft, files?.ids ?? []) !== "" && files?.saving !== true
  const takesFiles = files?.enabled === true && !disabled
  const picker = useRef<HTMLInputElement>(null)
  const [dropping, setDropping] = useState(false)
  const hasFiles = (e: DragEvent) => takesFiles && [...e.dataTransfer.types].includes("Files")
  // Typing @ suggests tasks to mention (CEL-250): the chat's projects', the picked one's first.
  const board = useBoard()
  const [editor, setEditor] = useState<TextEditorAdapter>()
  const mentionable = board ? mentionTasksOf(board, new Set(projects.map((p) => p.id))) : []
  const mentions = [{
    char: "@",
    pattern: MENTION_QUERY,
    maxLength: 40,
    items: (query: string) => matchMentions(mentionable, query, projectKey).map((t) => ({ value: t.key, label: `${t.key} ${t.title}` })),
    insert: (item: { readonly value: string }) => mentionText(item.value),
  }]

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

  return (
    <div className={wrapLook({ size })}>
      <div
        data-chat-composer=""
        data-dropping={dropping ? "" : undefined}
        onDragOver={(e) => {
          if (!hasFiles(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = "copy"
          setDropping(true)
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => {
          if (!hasFiles(e)) return
          e.preventDefault()
          setDropping(false)
          files?.attach([...e.dataTransfer.files])
        }}
        className={`@container flex flex-col rounded-lg border border-line-strong bg-raised transition-colors focus-within:border-accent focus-within:ring-1 focus-within:ring-accent data-dropping:border-accent data-dropping:ring-2 data-dropping:ring-accent ${disabled ? "opacity-50" : ""}`}
      >
        <TriggerMenu editor={editor} triggers={mentions}>
        <Textarea
          ref={(field) => {
            textareaRef.current = field
            if (field && editor?.element !== field) setEditor(textFieldAdapter(field))
          }}
          variant={TEXTAREA[size].variant}
          rows={TEXTAREA[size].rows}
          aria-label="Message Cello chat"
          placeholder={placeholder}
          maxLength={MAX_MESSAGE}
          disabled={disabled}
          value={draft}
          onChange={(e) => onDraftChange(e.currentTarget.value)}
          onPaste={(e) => {
            if (!takesFiles) return
            const pasted = [...(e.clipboardData?.files ?? [])]
            if (pasted.length === 0) return
            e.preventDefault()
            files?.attach(pasted)
          }}
          onKeyDown={(e) => {
            // The mention list took the key (Enter or Tab chose a task, Escape closed it).
            if (e.defaultPrevented) return
            if (e.key === "Tab" && e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              onApprovalModeChange(mode.next)
              return
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (canSend) onSend()
            }
          }}
        />
          <TriggerMenuStatus />
          <TriggerMenuContent>
            <TriggerMenuEmpty>No tasks match</TriggerMenuEmpty>
            <TriggerMenuList>
              {(state) =>
                state.items.flatMap((item) => typeof item === "object" && "value" in item && typeof item.value === "string" ? [
                  <TriggerMenuItem key={item.value} value={item.value} label={item.label}>
                    <span className="shrink-0 font-mono text-xs text-muted">{item.value}</span>
                    <span className="min-w-0 truncate">{item.label?.slice(item.value.length + 1)}</span>
                  </TriggerMenuItem>,
                ] : [])
              }
            </TriggerMenuList>
          </TriggerMenuContent>
        </TriggerMenu>
        {files ? <ComposerFiles files={files.files} onRemove={files.remove} /> : null}
        <div className={toolbarLook({ size })}>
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
                  <span className="truncate">All projects</span>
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

          <Menu>
            <MenuTrigger
              variant="setting"
              disabled={disabled}
              aria-label={`Approval mode: ${mode.label}`}
              title={`${mode.hint} · Shift+Tab for ${APPROVAL_MODES[mode.next].label}`}
              data-chat-approval-mode={approvalMode}
            >
              {MODE_ICONS[approvalMode]}
              {/* Up to this width the toolbar has no room to spare beside a long model name: the chevron and "access" go first. */}
              {approvalMode === "full" ? (
                <span className="whitespace-nowrap text-idle">
                  Full<span className="@max-[410px]:hidden"> access</span>
                </span>
              ) : (
                mode.label
              )}
              <span className="contents @max-[410px]:hidden">
                <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-faint" />
              </span>
            </MenuTrigger>
            <MenuContent side="top" align="start" size="wide">
              {/* The app answers with the mode as it stands: Full access waits for its dialog, so the menu shows no pick of its own. */}
              <MenuRadioGroup value={approvalMode} onValueChange={(value) => isApprovalMode(value) && onApprovalModeChange(value)}>
                {offeredModes(window.celloDesktop?.chat?.features).map((m) => (
                  <MenuRadioItem key={m} value={m} layout="detail" closeOnSelect>
                    <span className="mt-0.5 flex shrink-0">{MODE_ICONS[m]}</span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="leading-tight text-ink">{APPROVAL_MODES[m].label}</span>
                      <span className="text-[11px] leading-snug text-muted">{APPROVAL_MODES[m].hint}</span>
                    </span>
                    <MenuItemIndicator>
                      <CheckIcon className="size-3.5" />
                    </MenuItemIndicator>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </Menu>

          <Menu>
            <MenuTrigger
              variant="setting"
              disabled={disabled}
              aria-label={`Model: ${modelLabel(model, effort)}`}
              title="Model and effort, from the next message"
              data-chat-model-picker={`${model} ${effort}`}
            >
              <span className="whitespace-nowrap">{modelLabel(model, effort)}</span>
              <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-faint" />
            </MenuTrigger>
            <MenuContent side="top" align="start" size="wide">
              <MenuGroup>
                <MenuGroupLabel>Model</MenuGroupLabel>
                <MenuRadioGroup value={model} onValueChange={(value) => isChatModel(value) && onModelChange(value, effort)}>
                  {CHAT_MODELS.map((m) => (
                    <MenuRadioItem key={m.model} value={m.model} layout="detail">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="leading-tight text-ink">{m.label}</span>
                        <span className="text-[11px] leading-snug text-muted">{m.hint}</span>
                      </span>
                      <MenuItemIndicator>
                        <CheckIcon className="size-3.5" />
                      </MenuItemIndicator>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>Effort</MenuGroupLabel>
                <MenuRadioGroup value={effort} onValueChange={(value) => isChatEffort(value) && onModelChange(model, value)}>
                  {CHAT_EFFORTS.map((e) => (
                    <MenuRadioItem key={e.effort} value={e.effort}>
                      <span className="min-w-0 flex-1 truncate">{e.label}</span>
                      <MenuItemIndicator>
                        <CheckIcon className="size-3.5" />
                      </MenuItemIndicator>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuGroup>
            </MenuContent>
          </Menu>

          {files?.enabled ? (
            // At the panel's narrowest the toolbar has no room for it beside Send: paste and drop still attach there.
            <span className="contents @max-[340px]:hidden">
              <Button variant="ghost" size="icon" disabled={disabled} aria-label="Attach files" tooltip="Attach files · or paste or drop them" onClick={() => picker.current?.click()}>
                <PaperclipIcon aria-hidden className="size-3.5" />
              </Button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                data-chat-file-picker=""
                onChange={(e) => {
                  files.attach([...(e.currentTarget.files ?? [])])
                  e.currentTarget.value = ""
                }}
              />
            </span>
          ) : null}

          {page ? (
            <RemovableChip
              data-chat-page-chip={page.kind}
              icon={page.kind === "milestone" ? <MilestoneIcon aria-hidden className="size-3 shrink-0" /> : <FileTextIcon aria-hidden className="size-3 shrink-0" />}
              label={page.label}
              removeLabel={`Remove ${page.label} from context`}
              onRemove={onDismissPage}
              disabled={disabled}
            />
          ) : null}

          {taskKey ? (
            <RemovableChip data-chat-task-chip={taskKey} label={taskKey} removeLabel={`Remove ${taskKey} from context`} onRemove={onDismissTask} disabled={disabled} />
          ) : null}

          <div className="ml-auto flex shrink-0 items-center">
            {running ? (
              // Send's size, in Send's place: the swap doesn't move the toolbar, and a narrow panel keeps it in view.
              <Button variant="secondary" size="iconMd" aria-label="Stop" tooltip="Stop" onClick={onStop}>
                <span aria-hidden className="size-2.5 rounded-[2px] bg-current" />
              </Button>
            ) : (
              <Button variant="primary" size="iconMd" aria-label="Send" tooltip="Send" disabled={!canSend} onClick={onSend}>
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
      ) : notice !== null ? (
        <p data-chat-composer-notice="" className="mt-1.5 px-1 text-[11px] text-muted">
          {notice}
        </p>
      ) : showHint ? (
        <p className="mt-1.5 px-1 text-[11px] text-muted">Enter to send · Shift+Enter for a new line</p>
      ) : null}
    </div>
  )
}
