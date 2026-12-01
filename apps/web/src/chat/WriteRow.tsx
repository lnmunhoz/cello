// Write tool rows in the chat stream (CEL-153): one line per committed write with live task links,
// plus failed item reason and not-run items for partly completed or interrupted batches.
import { parseTaskKey } from "@cello/domain/taskKey"
import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  CircleAlertIcon,
  CircleMinusIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react"
import { Fragment } from "react"
import { TaskLink } from "../task/TaskKey.tsx"
import { singleLineText, splitTaskKey } from "./approval.ts"
import type { ToolItem } from "./groupItems.ts"

const LINK_CLASS =
  "rounded-sm whitespace-nowrap text-accent underline decoration-1 underline-offset-2 outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring"

function WriteIcon({ tool, summary }: { readonly tool: string; readonly summary: string }) {
  const cls = "mt-0.5 size-3.5 shrink-0 text-muted"
  switch (tool) {
    case "task_create":
      return <PlusIcon aria-hidden className={cls} />
    case "task_comment":
      return <MessageSquareIcon aria-hidden className={cls} />
    case "task_archive":
      return <ArchiveIcon aria-hidden className={cls} />
    case "task_change":
      return /^Moved\b/i.test(summary) ? <ArrowRightLeftIcon aria-hidden className={cls} /> : <PencilIcon aria-hidden className={cls} />
    default:
      return <PencilIcon aria-hidden className={cls} />
  }
}

function LinkedText({ text, taskKey }: { readonly text: string; readonly taskKey: string }) {
  const parts = splitTaskKey(text, taskKey)
  if (parts) {
    return (
      <>
        {parts.before}
        <TaskLink taskKey={parts.key} data-task-link={parts.key} className={LINK_CLASS}>
          {parts.key}
        </TaskLink>
        {parts.after}
      </>
    )
  }
  const parsed = parseTaskKey(taskKey)
  if (parsed) {
    const normalized = `${parsed.projectKey}-${parsed.number}`
    return (
      <>
        <TaskLink taskKey={normalized} data-task-link={normalized} className={LINK_CLASS}>
          {normalized}
        </TaskLink>{" "}
        {text}
      </>
    )
  }
  return <>{text}</>
}

function NotRunLine({ items, indented = false }: { readonly items: ReadonlyArray<string>; readonly indented?: boolean }) {
  return (
    <p data-chat-write-not-run="" className={`min-w-0 leading-relaxed text-muted ${indented ? "pl-5.5" : "flex-1"}`}>
      Not run:{" "}
      {items.map((entry, idx) => {
        const parsed = parseTaskKey(entry)
        const normalized = parsed ? `${parsed.projectKey}-${parsed.number}` : null
        return (
          <Fragment key={`${entry}-${idx}`}>
            {idx > 0 ? ", " : null}
            {normalized ? (
              <TaskLink taskKey={normalized} data-task-link={normalized} className={LINK_CLASS}>
                {normalized}
              </TaskLink>
            ) : (
              <span>{entry}</span>
            )}
          </Fragment>
        )
      })}
    </p>
  )
}

export function WriteRow({ tool, fresh }: { readonly tool: ToolItem; readonly fresh: boolean }) {
  const { items } = tool

  if (items !== null) {
    const hasDetails = items.done.length > 0 || items.failed !== null || items.notRun.length > 0
    return (
      <div data-chat-write={tool.toolUseId} className={`flex flex-col gap-1.5 ${fresh ? "chat-enter" : ""}`}>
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
                    <LinkedText text={entry.summary} taskKey={entry.key} />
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
          <div
            data-chat-write-failed={items.failed.key}
            role="alert"
            className="flex flex-col gap-1.5 rounded-lg border border-danger-line bg-danger-surface px-2.5 py-2 text-xs"
          >
            <div className="flex items-start gap-2">
              <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />
              <p className="min-w-0 flex-1 leading-relaxed break-words text-ink">
                <LinkedText text={items.failed.message} taskKey={items.failed.key} />
              </p>
            </div>
            {items.notRun.length > 0 ? <NotRunLine items={items.notRun} indented /> : null}
          </div>
        ) : items.notRun.length > 0 ? (
          <div className="flex items-start gap-2 rounded-lg border border-line bg-sunken px-2.5 py-2 text-xs text-muted dark:bg-raised">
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
      <div
        data-chat-write={tool.toolUseId}
        data-chat-write-running=""
        className={`flex items-center gap-2 py-0.5 text-xs text-muted ${fresh ? "chat-enter" : ""}`}
      >
        <WriteIcon tool={tool.tool} summary={text} />
        <span className="min-w-0 truncate">{text.endsWith("…") || text.endsWith("...") ? text : `${text}…`}</span>
      </div>
    )
  }

  return (
    <div
      data-chat-write={tool.toolUseId}
      className={`grid grid-cols-[16px_1fr] items-start gap-x-2 py-0.5 text-[13px] text-ink ${fresh ? "chat-enter" : ""}`}
    >
      <WriteIcon tool={tool.tool} summary={tool.summary} />
      <span className="min-w-0 leading-snug">{tool.summary}</span>
    </div>
  )
}
