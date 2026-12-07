// Write tool rows in the chat stream (CEL-153): one line per committed write with live task keys,
// plus the failed item's reason and the items never run, for a partly done or interrupted batch.
// A write that failed with no items (an error after approval, a write cut off by Stop, a reopened
// thread) shows as a failed row with its message.
import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  CircleAlertIcon,
  CircleMinusIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react"
import type { WriteRef } from "@cello/domain/chat"
import { Link } from "@tanstack/react-router"
import { createContext, Fragment, type ReactNode, useContext } from "react"
import { useBoard } from "../lib/hooks.ts"
import { isPlainClick } from "../viewer/viewer.ts"
import { Linkified } from "../viewer/ViewerLink.tsx"
import { singleLineText } from "./approval.ts"
import type { ToolItem } from "./groupItems.ts"

/** Opens a write row's milestone or page somewhere other than its board page: Chat home's docked board (CEL-254). */
export const WriteRefOpenContext = createContext<((ref: WriteRef) => void) | null>(null)

/** A write row's milestone or page as a link to its page, or into the docked board when there is one (CEL-254). */
function RefLink({ target, children }: { readonly target: WriteRef; readonly children: ReactNode }) {
  const openHere = useContext(WriteRefOpenContext)
  const board = useBoard()
  const projectKey = target.kind === "doc" ? target.projectKey : board?.projects[board.milestones[target.id]?.projectId ?? ""]?.key
  if (projectKey === undefined) return children
  const link =
    target.kind === "milestone"
      ? { to: "/$projectKey/milestones/$milestoneId" as const, params: { projectKey, milestoneId: target.id } }
      : { to: "/$projectKey/pages/$slug" as const, params: { projectKey, slug: target.slug } }
  return (
    <Link
      {...link}
      data-chat-write-ref={target.kind}
      onClick={(e) => {
        if (openHere === null || !isPlainClick(e)) return
        e.preventDefault()
        openHere(target)
      }}
      className="rounded-sm underline decoration-line-strong underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </Link>
  )
}

function WriteIcon({ tool, summary }: { readonly tool: string; readonly summary: string }) {
  const cls = "mt-0.5 size-3.5 shrink-0 text-muted"
  switch (tool) {
    case "task_create":
      return <PlusIcon aria-hidden className={cls} />
    case "task_comment":
      return <MessageSquareIcon aria-hidden className={cls} />
    case "task_archive":
      return <ArchiveIcon aria-hidden className={cls} />
    case "task_update":
    case "task_change":
      return /^Moved\b/i.test(summary) ? <ArrowRightLeftIcon aria-hidden className={cls} /> : <PencilIcon aria-hidden className={cls} />
    default:
      return <PencilIcon aria-hidden className={cls} />
  }
}

/** "Not run: CEL-3, New idea": keys as live keys, a new task's title as text. */
function NotRunLine({ items }: { readonly items: ReadonlyArray<string> }) {
  return (
    <p data-chat-write-not-run="" className="col-start-2 min-w-0 leading-relaxed text-muted">
      Not run:{" "}
      {items.map((entry, idx) => (
        <Fragment key={`${entry}-${idx}`}>
          {idx > 0 ? ", " : null}
          <Linkified text={entry} />
        </Fragment>
      ))}
    </p>
  )
}

/** The failed item's reason, or a failed write's own message, with what never ran under it. */
function FailedBox({ failedKey, message, notRun }: { readonly failedKey: string; readonly message: string; readonly notRun: ReadonlyArray<string> }) {
  return (
    <div
      data-chat-write-failed={failedKey}
      role="alert"
      className="grid grid-cols-[14px_1fr] gap-x-2 gap-y-1.5 rounded-lg border border-danger-line bg-danger-surface px-2.5 py-2 text-xs"
    >
      <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />
      <p className="min-w-0 leading-relaxed break-words text-ink">
        <Linkified text={message} />
      </p>
      {notRun.length > 0 ? <NotRunLine items={notRun} /> : null}
    </div>
  )
}

export function WriteRow({ tool, fresh }: { readonly tool: ToolItem; readonly fresh: boolean }) {
  const { items } = tool
  const enter = fresh ? "chat-enter" : ""

  if (items !== null) {
    const hasDetails = items.done.length > 0 || items.failed !== null || items.notRun.length > 0
    return (
      <div data-chat-write={tool.toolUseId} className={`flex flex-col gap-1.5 ${enter}`}>
        {items.done.length > 0 ? (
          <div className="-mx-1.5 flex flex-col">
            {items.done.map((entry) => (
              <div
                key={entry.key}
                data-chat-write-done={entry.key}
                className="grid grid-cols-[16px_1fr] items-start gap-x-2 rounded-md px-1.5 py-1.5 transition-colors hover:bg-hover"
              >
                <WriteIcon tool={tool.tool} summary={entry.summary} />
                <div className="min-w-0">
                  <p className="text-[13px] leading-snug text-ink">
                    <Linkified text={entry.summary} />
                  </p>
                  {entry.title ? (
                    <p title={singleLineText(entry.title)} className="truncate whitespace-nowrap text-xs text-muted">
                      {singleLineText(entry.title)}
                    </p>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {items.failed !== null ? (
          <FailedBox failedKey={items.failed.key} message={items.failed.message} notRun={items.notRun} />
        ) : items.notRun.length > 0 ? (
          <div className="grid grid-cols-[14px_1fr] gap-x-2 rounded-lg border border-line bg-sunken px-2.5 py-2 text-xs text-muted dark:bg-raised">
            <CircleMinusIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted" />
            <NotRunLine items={items.notRun} />
          </div>
        ) : null}

        {!hasDetails && tool.summary ? (
          <div className="grid grid-cols-[16px_1fr] items-start gap-x-2 py-0.5 text-[13px] text-ink">
            <WriteIcon tool={tool.tool} summary={tool.summary} />
            <span className="min-w-0 leading-snug">{tool.summary}</span>
          </div>
        ) : null}
      </div>
    )
  }

  if (tool.ok === null) {
    const text = tool.summary.trim() || "Applying changes"
    return (
      <div data-chat-write={tool.toolUseId} data-chat-write-running="" className={`flex items-center gap-2 py-0.5 text-xs text-muted ${enter}`}>
        <WriteIcon tool={tool.tool} summary={text} />
        <span className="min-w-0 truncate">{text.endsWith("…") || text.endsWith("...") ? text : `${text}…`}</span>
      </div>
    )
  }

  if (tool.ok === false) {
    // No items: the write didn't report what it did. Its text is why, or what it was doing when it stopped.
    const summary = tool.summary.trim()
    const message = summary ? `Didn't finish: ${summary}` : "This change didn't finish."
    return (
      <div data-chat-write={tool.toolUseId} className={enter}>
        <FailedBox failedKey="" message={message} notRun={[]} />
      </div>
    )
  }

  return (
    <div data-chat-write={tool.toolUseId} className={`grid grid-cols-[16px_1fr] items-start gap-x-2 py-0.5 text-[13px] text-ink ${enter}`}>
      <WriteIcon tool={tool.tool} summary={tool.summary} />
      <span className="min-w-0 leading-snug">
        {tool.ref ? <RefLink target={tool.ref}>{tool.summary}</RefLink> : <Linkified text={tool.summary} />}
      </span>
    </div>
  )
}
