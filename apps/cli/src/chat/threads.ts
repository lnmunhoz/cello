// Chat threads are Claude Code's own sessions (CEL-153): Cello keeps no list, transcript or title of its own.
// Each board gets its own working folder, so its sessions land in their own Claude Code project and
// `listSessions({ dir })` lists only them. These are the pure parts: the folder, titles, and a transcript read
// back into panel rows.
import * as path from "node:path"
import { filesInBlock } from "./attachments.ts"
import { type ChatItem, isReadTool, isWriteDenial, MAX_TITLE, parseItemResult } from "@cello/domain/chat"
import * as Predicate from "effect/Predicate"
import { plain } from "./boardContext.ts"
import { oneLine } from "@cello/text/cut"
import { externalError, externalSummary, splitToolName, startSummary, stringField } from "./tools.ts"
import { writeLine, writeRowSummary } from "./chatTools.ts"

/** The board's origin as a folder name: `127.0.0.1-4747`, `cello.box`. localhost is 127.0.0.1. */
export const boardKey = (httpUrl: string): string => {
  const url = new URL(httpUrl)
  const host = url.hostname.toLowerCase() === "localhost" ? "127.0.0.1" : url.hostname.toLowerCase()
  return (url.port ? `${host}-${url.port}` : host).replaceAll(/[^a-z0-9.-]/g, "-")
}

/** `<chat dir>/<board key>/work`: the empty folder chat runs `claude` in for this board. */
export const chatFolder = (chatDir: string, httpUrl: string): string => {
  const key = boardKey(httpUrl)
  const folder = path.join(chatDir, key, "work")
  // A host of `.` or `..` would share the chat folder itself or reach outside it.
  if (/^\.*$/.test(key) || path.relative(chatDir, folder).startsWith("..")) throw new Error(`Cello chat can't use the board address ${httpUrl}.`)
  return folder
}

/** A new thread's title: the user's first message on one line, at most 60 characters. */
export const threadTitle = (text: string): string => oneLine(text, MAX_TITLE - 1)

/** The thread list: newest first, 50 shown. */
export const threadsOf = (sessions: ReadonlyArray<{ readonly sessionId: string; readonly summary: string; readonly lastModified: number }>) =>
  [...sessions].sort((a, b) => b.lastModified - a.lastModified).slice(0, 50).map((s) => ({ sessionId: s.sessionId, title: s.summary, updatedAt: s.lastModified }))

/**
 * What chat added before the user's words, exactly as `send` joins it: an earlier chat's summary, then the board
 * context. Neither holds an angle bracket (plain), so the match can't run on into the user's own text.
 */
const ADDED = /^(?:<earlier_chat>\n[^<>]*\n<\/earlier_chat>\n\n)?(?:<board_context>\n[^<>]*\n<\/board_context>\n\n)?/

type Block = { readonly type?: string; readonly text?: string; readonly id?: string; readonly name?: string; readonly input?: unknown; readonly tool_use_id?: string; readonly is_error?: boolean; readonly content?: unknown }

/** A content block of a transcript, with each field it has of the type it should be. */
const blockOf = (value: unknown): Block => ({
  type: stringField(value, "type"),
  text: stringField(value, "text"),
  id: stringField(value, "id"),
  name: stringField(value, "name"),
  input: Predicate.hasProperty(value, "input") ? value.input : undefined,
  tool_use_id: stringField(value, "tool_use_id"),
  is_error: Predicate.hasProperty(value, "is_error") && value.is_error === true,
  content: Predicate.hasProperty(value, "content") ? value.content : undefined,
})

const blocksOf = (content: unknown): ReadonlyArray<Block> =>
  typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content.map(blockOf) : []

/** A transcript (getSessionMessages) as panel rows: the user's words, the replies, one row per tool call. */
export const itemsOf = (messages: ReadonlyArray<{ readonly type: string; readonly message: unknown }>): ChatItem[] => {
  const items: ChatItem[] = []
  for (const { type, message } of messages) {
    const { content, id } = (message ?? {}) as { content?: unknown; id?: string }
    for (const block of blocksOf(content)) {
      if (type === "user" && block.type === "text" && block.text !== undefined) {
        // A message's files (CEL-245) come after its words, as an <attachments> block: chips on that message.
        const files = filesInBlock(block.text)
        const last = items.at(-1)
        if (files !== null) {
          if (last?.kind === "user" && files.length > 0) items[items.length - 1] = { ...last, files }
          continue
        }
        const text = block.text.replace(ADDED, "")
        if (text) items.push({ kind: "user", text })
      } else if (type === "user" && block.type === "tool_result") {
        const at = items.findIndex((i) => i.kind === "tool" && i.toolUseId === block.tool_use_id)
        const row = items[at]
        if (row?.kind !== "tool") continue
        // A write's result is its items: the row gets them back, with the line the panel showed. A denied write
        // (cancelled, closed, not approved) gets its sentence, as live, so the panel hides it the same way.
        const isWrite = row.server === undefined && !isReadTool(row.tool)
        const text = blocksOf(block.content).map((b) => b.text ?? "").join("")
        // A failed call to one of the user's servers says why, as live.
        if (row.server !== undefined && block.is_error === true) {
          items[at] = { ...row, ok: false, summary: externalError(text) || row.summary }
          continue
        }
        const written = isWrite ? parseItemResult(text) : null
        items[at] = written !== null
          ? { ...row, ok: written.failed === null && written.notRun.length === 0, summary: writeRowSummary(row.tool, written), items: written }
          : isWrite && isWriteDenial(text)
          ? { ...row, ok: false, summary: text.trim() }
          : isWrite
          // A write that isn't a task batch: its first line, what it did or why it didn't, as live.
          ? { ...row, ok: block.is_error !== true, summary: writeLine(text) || row.summary }
          : { ...row, ok: block.is_error !== true }
      } else if (type === "assistant" && block.type === "text" && block.text) {
        const last = items.at(-1)
        const messageId = id ?? ""
        if (last?.kind === "assistant" && last.id === messageId) items[items.length - 1] = { ...last, text: last.text + block.text }
        else items.push({ kind: "assistant", id: messageId, text: block.text })
      } else if (type === "assistant" && block.type === "tool_use" && block.id !== undefined) {
        const { server, tool } = splitToolName(block.name ?? "")
        items.push(server === null
          ? { kind: "tool", toolUseId: block.id, tool, summary: startSummary(tool, block.input), ok: null, items: null }
          : { kind: "tool", toolUseId: block.id, tool, server, summary: externalSummary(block.input), ok: null, items: null })
      }
    }
  }
  // A call with no result never finished (chat closed while its card was open): nothing runs in a reopened thread.
  return items.map((i) => (i.kind === "tool" && i.ok === null ? { ...i, ok: false, summary: "Didn't finish" } : i))
}

/**
 * An old thread's last 10 messages, cut to 4,000 characters, for the first message of a chat started from it.
 * One line each, through plain, so a message can't close the block; the system prompt calls it data. Empty
 * when the thread has no messages left.
 */
export const seedText = (items: ReadonlyArray<ChatItem>): string => {
  const lines = items.flatMap((i) => (i.kind === "user" ? [`User: ${plain(i.text)}`] : i.kind === "assistant" ? [`Assistant: ${plain(i.text)}`] : [])).slice(-10)
  return lines.length === 0 ? "" : `<earlier_chat>\n${lines.join("\n").slice(-4_000)}\n</earlier_chat>`
}
