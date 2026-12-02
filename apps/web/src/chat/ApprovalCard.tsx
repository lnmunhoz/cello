// Approval card and its collapsed one-line outcome row for Cello chat writes (CEL-153).
import { projectByKey, statusesOf } from "@cello/client/sync/selectors"
import type { Status } from "@cello/contract/entities"
import type { ApprovalRequested, ChatCommand } from "@cello/domain/chat"
import { sameName } from "@cello/domain/names"
import { plural } from "@cello/domain/words"
import { urlParts } from "@cello/text/linkify"
import { Button, Checkbox } from "@cello/ui"
import {
  ArchiveIcon,
  ArrowRightIcon,
  ArrowRightLeftIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  CircleXIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react"
import { Fragment, useEffect, useRef, useState } from "react"
import { StatusIcon } from "../components/StatusIcon.tsx"
import { useBoard, useWorkspaceId } from "../lib/hooks.ts"
import { TaskLink } from "../task/TaskKey.tsx"
import {
  type CardOutcome,
  cardProjectKey,
  formatApproveLabel,
  cardOutcomeLabel,
  singleLineText,
} from "./approval.ts"

function CardVerbIcon({ verb }: { readonly verb: string }) {
  const cls = "mt-0.5 size-3.5 shrink-0 text-accent"
  switch (verb) {
    case "Move":
      return <ArrowRightLeftIcon aria-hidden className={cls} />
    case "Create":
      return <PlusIcon aria-hidden className={cls} />
    case "Comment on":
      return <MessageSquareIcon aria-hidden className={cls} />
    case "Archive":
      return <ArchiveIcon aria-hidden className={cls} />
    default:
      return <PencilIcon aria-hidden className={cls} />
  }
}

type ApprovalChange = ApprovalRequested["rows"][number]["changes"][number]

const findStatus = (statuses: ReadonlyArray<Status>, name: string | null): Status | undefined =>
  name === null ? undefined : statuses.find((s) => sameName(s.name, name))

export function ApprovalCard({
  card,
  projectName,
  fresh,
  onDecide,
}: {
  readonly card: ApprovalRequested
  readonly projectName: string | null
  readonly fresh: boolean
  /** False when the answer couldn't be sent: the card unlocks and says so. */
  readonly onDecide: (command: Extract<ChatCommand, { kind: "decide" }>) => boolean
}) {
  const board = useBoard()
  const workspaceId = useWorkspaceId()
  const statuses = board && workspaceId ? statusesOf(board, workspaceId) : []
  const [checkedIndexes, setCheckedIndexes] = useState<ReadonlyArray<number>>(() => card.rows.map((r) => r.index))
  const [submitted, setSubmitted] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)
  const firstBoxRef = useRef<HTMLButtonElement>(null)

  // A card opening takes focus from the composer (or from nowhere), never from the board: its first checkbox,
  // where Enter does nothing, so a key meant for the composer can't approve. A card with no rows focuses
  // itself; Tab reaches Cancel and the approve button.
  useEffect(() => {
    const active = document.activeElement
    if (active !== null && active !== document.body && active.closest("[data-chat-composer]") === null) return
    ;(firstBoxRef.current ?? sectionRef.current)?.focus({ preventScroll: true })
  }, [card.requestId])

  const targetKey = cardProjectKey(card)
  const targetProject = board && targetKey ? projectByKey(board, targetKey) : undefined
  const scopeLabel = targetProject?.name ?? projectName
  const subtitle = scopeLabel ? `${scopeLabel} · nothing changes until you choose` : "Nothing changes until you choose"

  const checkedSet = new Set(checkedIndexes)
  const checkedCount = checkedIndexes.length
  const approveLabel = formatApproveLabel(card, checkedIndexes)

  const toggleRow = (rowIndex: number) => {
    if (submitted) return
    setCheckedIndexes((prev) =>
      prev.includes(rowIndex)
        ? prev.filter((i) => i !== rowIndex)
        : card.rows.map((r) => r.index).filter((i) => i === rowIndex || prev.includes(i)),
    )
  }

  const [sendFailed, setSendFailed] = useState(false)

  const decide = (command: Extract<ChatCommand, { kind: "decide" }>) => {
    setSubmitted(true)
    setSendFailed(false)
    if (onDecide(command)) return
    setSubmitted(false)
    setSendFailed(true)
  }

  const handleApprove = () => {
    if (submitted || checkedCount === 0) return
    decide({ kind: "decide", requestId: card.requestId, allow: true, items: [...checkedIndexes] })
  }

  const handleCancel = () => {
    if (submitted) return
    decide({ kind: "decide", requestId: card.requestId, allow: false })
  }

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label={card.title}
      data-chat-approval-card={card.requestId}
      className={`overflow-hidden rounded-lg border border-line-strong bg-raised shadow-card outline-none ${fresh ? "chat-enter" : ""}`}
    >
      <header className="grid grid-cols-[16px_1fr] gap-x-2 border-b border-line px-3 py-2.5">
        <CardVerbIcon verb={card.verb} />
        <p className="min-w-0 text-[13px] leading-snug font-semibold text-ink">{card.title}</p>
        <p className="col-start-2 mt-0.5 text-xs text-muted">{subtitle}</p>
      </header>

      <div className="max-h-80 divide-y divide-line overflow-y-auto">
        {card.rows.map((row) => {
          const checked = checkedSet.has(row.index)
          const cleanTitle = singleLineText(row.title)
          const checkboxLabel = row.key ? `${row.key} ${cleanTitle}` : `New task ${cleanTitle}`
          return (
            <div
              key={row.index}
              data-chat-approval-row={row.index}
              data-checked={checked ? "true" : "false"}
              onClick={(e) => {
                // oxlint-disable-next-line @nkzw/no-instanceof -- a DOM node in the page's own realm, where instanceof is the check
                if (e.target instanceof Element && e.target.closest("a, button, input, [data-chat-change-body], [data-chat-change-links]")) return
                toggleRow(row.index)
              }}
              className="grid min-h-[52px] cursor-pointer grid-cols-[16px_1fr] items-start gap-x-2.5 px-3 py-2.5 transition-colors hover:bg-hover"
            >
              <span className="mt-0.5 inline-flex">
                <Checkbox
                  ref={row.index === card.rows[0]?.index ? firstBoxRef : undefined}
                  checked={checked}
                  disabled={submitted}
                  aria-label={checkboxLabel}
                  onCheckedChange={() => toggleRow(row.index)}
                />
              </span>

              <div className="min-w-0">
                <div className="flex min-w-0 items-baseline gap-2">
                  {row.key !== null ? (
                    <TaskLink
                      taskKey={row.key}
                      data-task-link={row.key}
                      className={`shrink-0 rounded-sm text-xs tabular-nums outline-none hover:text-accent hover:underline focus-visible:ring-2 focus-visible:ring-ring ${
                        checked ? "text-muted" : "text-faint"
                      }`}
                    >
                      {row.key}
                    </TaskLink>
                  ) : (
                    <span
                      data-chat-new-key=""
                      className={`shrink-0 rounded bg-sunken px-1 py-px text-[11px] font-medium dark:bg-hover ${
                        checked ? "text-muted" : "text-faint"
                      }`}
                    >
                      new
                    </span>
                  )}
                  <span
                    data-chat-approval-title=""
                    title={cleanTitle}
                    className={`min-w-0 truncate whitespace-nowrap text-[13px] ${
                      checked ? "text-ink" : row.changes.length === 0 ? "text-faint line-through" : "text-faint"
                    }`}
                  >
                    {cleanTitle}
                  </span>
                </div>

                {row.changes.length > 0 ? (
                  <div className="mt-1 flex flex-col gap-1.5">
                    {row.changes.map((chg, idx) => (
                      <ChangeLine key={`${chg.field}-${idx}`} change={chg} statuses={statuses} checked={checked} />
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>

      <footer className="flex items-center gap-2 border-t border-line bg-sunken px-3 py-2.5 dark:bg-surface">
        {sendFailed ? (
          <span role="alert" data-chat-approval-error="" className="mr-auto text-xs text-danger">
            Couldn&apos;t send your answer. Try again.
          </span>
        ) : card.rows.length > 1 ? (
          <span data-chat-approval-count="" className="mr-auto text-xs text-muted tabular-nums">
            {checkedCount} of {card.rows.length} selected
          </span>
        ) : checkedCount === 0 ? (
          <span data-chat-approval-count="" className="mr-auto text-xs text-muted">
            None selected
          </span>
        ) : (
          <span className="mr-auto" />
        )}
        <Button variant="secondary" size="md" disabled={submitted} onClick={handleCancel}>
          Cancel
        </Button>
        <Button variant="primary" size="md" disabled={submitted || checkedCount === 0} onClick={handleApprove}>
          {approveLabel}
        </Button>
      </footer>
    </section>
  )
}

function ChangeLine({
  change,
  statuses,
  checked,
}: {
  readonly change: ApprovalChange
  readonly statuses: ReadonlyArray<Status>
  readonly checked: boolean
}) {
  const afterClass = checked ? "font-medium text-ink" : "text-faint line-through"

  if (change.field === "column") {
    const fromStatus = findStatus(statuses, change.from)
    const toStatus = findStatus(statuses, change.to)
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
        {change.from !== null ? (
          <>
            <span className="inline-flex items-center gap-1">
              {fromStatus ? <StatusIcon category={fromStatus.category} color={fromStatus.color} size={12} /> : null}
              <span>{change.from}</span>
            </span>
            <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
          </>
        ) : null}
        <span className={`inline-flex items-center gap-1 ${afterClass}`}>
          {toStatus ? <StatusIcon category={toStatus.category} color={toStatus.color} size={12} /> : null}
          <span>{change.to ?? "None"}</span>
        </span>
      </div>
    )
  }

  if (change.field === "comment" || change.field === "description" || change.body !== undefined) {
    const fullBody = change.body !== undefined && change.body !== "" ? change.body : null
    // `to` is already the first line (the whole text is `body`).
    const line = change.to ?? ""
    const links = change.links ?? []
    const replacesCount = change.field === "description" && change.from !== null && change.from.length > 0 ? change.from.length : null

    if (fullBody !== null || links.length > 0 || replacesCount !== null) {
      return (
        <div className="flex min-w-0 flex-col gap-1 text-xs text-muted">
          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span>{change.field}</span>
            {replacesCount !== null ? (
              <span data-chat-replaces-note="" className="tabular-nums text-muted">
                · replaces {plural(replacesCount, "character")}
              </span>
            ) : null}
          </div>
          {fullBody !== null ? (
            <div
              data-chat-change-body=""
              className={`max-h-32 overflow-y-auto rounded border border-line bg-sunken px-2 py-1.5 text-xs leading-relaxed break-words whitespace-pre-wrap dark:bg-surface ${
                checked ? "text-ink" : "text-faint line-through"
              }`}
            >
              {fullBody}
            </div>
          ) : line ? (
            <span title={line} className={`min-w-0 truncate ${checked ? "text-ink" : "text-faint line-through"}`}>
              {line}
            </span>
          ) : null}
          {links.length > 0 ? (
            <p data-chat-change-links="" className="break-all text-xs leading-relaxed text-muted">
              Links:{" "}
              {links.map((raw, idx) => {
                const { host, rest } = urlParts(raw)
                return (
                  <Fragment key={`${raw}-${idx}`}>
                    {idx > 0 ? ", " : null}
                    <span data-chat-link-host="" className={checked ? "font-medium text-ink" : "text-faint line-through"}>
                      {host}
                    </span>
                    {rest ? <span className={checked ? "text-muted" : "text-faint line-through"}>{rest}</span> : null}
                  </Fragment>
                )
              })}
            </p>
          ) : null}
        </div>
      )
    }

    return (
      <div className="flex min-w-0 items-baseline gap-1.5 text-xs text-muted">
        <span className="shrink-0">{change.field}:</span>
        <span title={line} className={`min-w-0 truncate ${checked ? "text-ink" : "text-faint line-through"}`}>
          {line || "None"}
        </span>
      </div>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
      {change.field !== "place" ? <span>{change.field}:</span> : null}
      {change.from !== null ? (
        <>
          <span>{change.from}</span>
          <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-faint" />
        </>
      ) : null}
      <span className={afterClass}>{change.to ?? "None"}</span>
    </div>
  )
}

export function DecidedCardRow({
  title,
  outcome,
  auto = false,
  fresh,
}: {
  readonly title: string
  readonly outcome: CardOutcome
  /** Applied by the approval mode `auto`: no card was shown. */
  readonly auto?: boolean
  readonly fresh: boolean
}) {
  return (
    <div
      data-chat-card-outcome={outcome}
      data-chat-card-auto={auto ? "" : undefined}
      className={`flex min-h-8 items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted ${
        fresh ? "chat-card-collapse" : ""
      }`}
    >
      {outcome === "approved" ? (
        <CircleCheckIcon aria-hidden className="size-3.5 shrink-0 text-answered" />
      ) : outcome === "cancelled" ? (
        <CircleXIcon aria-hidden className="size-3.5 shrink-0 text-muted" />
      ) : (
        <CircleMinusIcon aria-hidden className="size-3.5 shrink-0 text-muted" />
      )}
      <span title={title} className="min-w-0 flex-1 truncate">
        {title}
      </span>
      <span className="shrink-0 font-medium text-muted">{cardOutcomeLabel(outcome, auto)}</span>
    </div>
  )
}
