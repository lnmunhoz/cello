import type { BoardState } from "@cello/client/sync/applyEvents"
import { foldRuns, timelineOf } from "@cello/client/timeline"
import type { Comment, Task } from "@cello/contract/entities"
import { useAtomSet, useAtomValue } from "@effect/atom-react"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import { MoreHorizontalIcon } from "lucide-react"
import { useId, useState } from "react"
import { Button } from "../components/ui/Button.tsx"
import { Textarea } from "../components/ui/Input.tsx"
import { Markdown } from "../components/ui/Markdown.tsx"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../components/ui/Menu.tsx"
import { commands, commentsFamily, historyFamily, timelineFamily } from "../lib/cello.ts"
import { relativeTime } from "../lib/format.ts"
import { authorName } from "../lib/author.ts"
import { ScreenshotBox, ScreenshotThumbs } from "../screenshots/Screenshots.tsx"
import { uploadUrl } from "../screenshots/screenshots.ts"
import { useScreenshotUpload } from "../screenshots/useScreenshotUpload.ts"
import { addScreenshot, removeScreenshot, toComment, useCommentDraft } from "./commentDraft.ts"
import { Reactions } from "./Reactions.tsx"
import { TimelineFoldRow, TimelineLineRow } from "./TimelineEvents.tsx"

interface CommentsProps {
  readonly board: BoardState
  readonly task: Task
  readonly placeholder?: string | undefined
  /**
   * The comment the task was opened at from ⌘K (CEL-43): it scrolls into view and flashes once. On its
   * board it's the task's `?comment=<id>`; in another page's side panel, the panel's own address's (CEL-144).
   */
  readonly target?: string | undefined
  /**
   * Whether one-line events (status moves, the release) sit between the comments (CEL-160). On by default; `false` leaves a plain list of comments.
   */
  readonly events?: boolean | undefined
}

/**
 * A task's comments, oldest first, and a box to add one (⌘Enter or Comment). The box takes pasted and
 * dropped screenshots (CEL-73); its words and screenshots are the task's comment draft, kept on this device
 * until sent.
 *
 * Between the comments, in time order, one line for each status move and release (CEL-160); three or more
 * lines in a row fold, leaving the newest, except after the newest comment.
 */
export function Comments({ board, task, placeholder = "Leave a comment…", target, events = true }: CommentsProps) {
  const result = useAtomValue(commentsFamily(task.id))
  const add = useAtomSet(commands.addComment, { mode: "promiseExit" })
  const { draft, update, clear } = useCommentDraft(task.id)
  const { uploading, attach } = useScreenshotUpload(uploadUrl(task.id))
  const toSend = uploading > 0 ? null : toComment(draft)
  const headingId = useId()
  const comments = AsyncResult.isSuccess(result) ? result.value.filter((c) => c.deletedAt === null) : []
  const history = useAtomValue(historyFamily(task.id))
  const timeline = useAtomValue(timelineFamily(task.id))
  const thread = foldRuns(
    timelineOf({
      comments,
      history: events && AsyncResult.isSuccess(history) ? history.value : [],
      timeline: events && AsyncResult.isSuccess(timeline) ? timeline.value : { releases: [] },
      statuses: board.statuses,
    }),
  )

  const submit = async () => {
    if (toSend === null) return
    const exit = await add({ taskId: task.id, ...toSend })
    if (exit._tag === "Success") clear()
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-[13px] font-semibold">
        Comments
      </h3>
      {AsyncResult.isInitial(result) ? <p className="text-xs text-faint">Loading comments…</p> : null}
      <ul className="flex flex-col gap-2">
        {thread.map((item) =>
          item.kind === "comment" ? (
            <CommentItem key={item.id} board={board} comment={item.comment} target={item.id === target} />
          ) : item.kind === "fold" ? (
            <TimelineFoldRow key={item.id} board={board} fold={item} />
          ) : (
            <TimelineLineRow key={item.id} board={board} line={item.line} />
          ),
        )}
      </ul>
      <div className="flex flex-col gap-2">
        <ScreenshotBox
          label="New comment"
          placeholder={placeholder}
          value={draft.body}
          screenshots={draft.attachments}
          onChange={(body) => update((d) => ({ ...d, body }))}
          onAttach={(files) => void attach(files, (attachment) => update((d) => addScreenshot(d, attachment)))}
          onRemove={(id) => update((d) => removeScreenshot(d, id))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void submit()
            }
          }}
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {uploading > 0 ? <span className="text-xs text-muted">Uploading…</span> : null}
          <Button variant="secondary" size="sm" onClick={submit} disabled={toSend === null}>
            Comment
          </Button>
        </div>
      </div>
    </section>
  )
}

/** `target`: the comment the task was opened at; it's scrolled to on arrival and flashes once. */
function CommentItem({ board, comment, target }: { board: BoardState; comment: Comment; target: boolean }) {
  const edit = useAtomSet(commands.editComment, { mode: "promiseExit" })
  const remove = useAtomSet(commands.deleteComment)
  const [draft, setDraft] = useState<string | null>(null)

  const save = async () => {
    if (draft === null || draft.trim() === "" || draft.trim() === comment.body) return setDraft(null)
    const exit = await edit({ id: comment.id, body: draft.trim() })
    if (exit._tag === "Success") setDraft(null)
  }

  return (
    <li
      data-comment-id={comment.id}
      data-target={target ? "" : undefined}
      ref={target ? (el) => el?.scrollIntoView({ block: "center" }) : undefined}
      className={`flex flex-col gap-1.5 rounded-lg border border-line bg-raised px-3 py-2.5 shadow-card ${target ? "comment-flash" : ""}`}
    >
      <div className="flex items-center gap-2 text-xs">
        {/* You, or the source an agent's comment came from (CEL-232). */}
        <span className="min-w-0 truncate font-medium text-ink" data-comment-author>
          {authorName(board, comment.actorId)}
        </span>
        <span className="text-faint">
          {relativeTime(comment.createdAt)}
          {comment.updatedAt > comment.createdAt ? " · edited" : ""}
        </span>
        <span className="ml-auto">
          <Menu
            onAction={(value) => {
              if (value === "edit") setDraft(comment.body)
              if (value === "delete") remove({ id: comment.id })
            }}
          >
            <MenuTrigger aria-label="Comment actions">
              <MoreHorizontalIcon className="size-3.5" />
            </MenuTrigger>
            <MenuContent>
              <MenuItem value="edit">Edit</MenuItem>
              <MenuItem value="delete" variant="danger">
                Delete
              </MenuItem>
            </MenuContent>
          </Menu>
        </span>
      </div>
      {draft === null ? (
        comment.body === "" ? null : <Markdown source={comment.body} />
      ) : (
        <div className="flex flex-col gap-2">
          <Textarea
            variant="comment"
            aria-label="Edit comment"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save()
              if (e.key === "Escape") setDraft(null)
            }}
          />
          <div className="flex justify-end gap-1">
            <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button variant="secondary" size="sm" onClick={save}>
              Save
            </Button>
          </div>
        </div>
      )}
      <ScreenshotThumbs shots={comment.attachments ?? []} size="sm" label="Screenshots" />
      {/* The footer: emoji reactions (CEL-77). */}
      {draft === null ? <Reactions board={board} comment={comment} /> : null}
    </li>
  )
}
