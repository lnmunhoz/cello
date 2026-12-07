// Cello chat's tools (CEL-244): the MCP tools (@cello/mcp), the same ones `cello mcp` serves, run in-process. A read
// runs as called. A write or destructive call reaches its handler only after its card was approved (ChatAgent's
// canUseTool), and runs only the input that was approved, claimed once by its tool call, under command ids from that
// call (ToolCall), stopping at Stop: an SDK replay of the call writes nothing twice. A task_update's items carry the
// versions its card showed, so a change someone made since is refused.
import type { BatchResult } from "@cello/client/batch"
import type { ItemResult, WriteRef } from "@cello/domain/chat"
import { plural } from "@cello/domain/words"
import { ToolCall } from "@cello/mcp/McpBoard"
import { callTool } from "@cello/mcp/server"
import { type ToolNeeds, TOOLS } from "@cello/mcp/tools"
import * as Effect from "effect/Effect"
import * as Tool from "effect/ai/Tool"
import { type Approval, NOT_APPROVED } from "./policy.ts"
import { oneLine } from "@cello/text/cut"
import { type ChatTool, type ToolResult, toolSignalOf, toolUseIdOf } from "./tools.ts"

export interface ChatToolDeps {
  /** Runs a call with the board's services, and McpBoard for this chat's board and project. */
  readonly run: <A>(effect: Effect.Effect<A, never, ToolNeeds>) => Promise<A>
  /** The approval a write's call was given, claimed once. */
  readonly claim: (tool: string, toolUseId: string | null, input: unknown) => Approval | null
  /**
   * A call finished: its row's line; for a write or destructive call, whether it went in and a task write's items.
   * Only a write lets the next card read the board after it: a read can end while an earlier write still runs.
   */
  readonly finished: (id: string | null, summary: string, write?: WriteDone) => void
}

/** How a write or destructive call ended: ok when all of it went in, a task write's items, or the milestone or page it made. */
export interface WriteDone {
  readonly ok: boolean
  readonly batch?: BatchResult
  readonly ref?: WriteRef
}

const UNCHECKED_NOTE = "Lucas unchecked these on the card, so they weren't changed. Don't retry them unless he asks."

/** A write row's line: the one item done, all moved to one column, or how many of how many. */
export const writeRowSummary = (tool: string, items: ItemResult): string => {
  const total = items.done.length + (items.failed ? 1 : 0) + items.notRun.length
  if (items.failed === null && items.notRun.length === 0 && items.done.length === 1) return items.done[0]!.summary
  const to = items.done[0]?.movedTo
  if (items.done.length === total && to !== undefined && items.done.every((d) => d.movedTo === to)) return `Moved ${plural(total, "task")} to ${to}`
  const past = {
    task_create: "Created",
    task_update: "Changed",
    // A thread from before CEL-244 called it task_change: its rows read back the same.
    task_change: "Changed",
    task_archive: "Archived",
    task_unarchive: "Restored",
    task_comment: "Commented on",
  }[tool] ?? "Did"
  return items.done.length === total ? `${past} ${plural(total, "task")}` : `${items.done.length} of ${plural(total, "task")} done`
}

/** A write's row line from its answer: the first line, the CLI's sentence. */
export const writeLine = (text: string) => oneLine(text.split("\n")[0]!, 120)

const errorResult = (text: string): ToolResult => ({ isError: true, content: [{ type: "text", text }] })

export const chatTools = (deps: ChatToolDeps): ReadonlyArray<ChatTool> =>
  TOOLS.map((tool) => ({
    name: tool.name,
    kind: tool.kind,
    description: tool.description,
    inputSchema: Tool.getJsonSchemaFromSchema(tool.params),
    handler: async (args, extra) => {
      const id = toolUseIdOf(extra)
      const approval = tool.kind === "read" ? null : deps.claim(tool.name, id, args)
      const write = tool.kind !== "read"
      if (write && approval === null) {
        deps.finished(id, NOT_APPROVED, { ok: false })
        return errorResult(NOT_APPROVED)
      }
      // The SDK's signal for this call, and the turn's: Stop ends the write even if the SDK leaves the handler running.
      const signals = [toolSignalOf(extra), approval?.signal].filter((s) => s !== undefined)
      const call = callTool(tool, args)
      const reply = await deps.run(
        approval === null ? call : Effect.provideService(call, ToolCall, { baseId: approval.baseId, signal: signals.length ? AbortSignal.any(signals) : undefined }),
      )
      if (reply.batch !== undefined) {
        const { items, ok } = reply.batch
        deps.finished(id, writeRowSummary(tool.name, items), { ok, batch: reply.batch })
        // The items as JSON, as before CEL-244: a reopened thread reads its rows back from them (threads.ts).
        // Rows Lucas unchecked never reached the handler: without the note the model reads them as missed and retries.
        const told = approval === null || approval.unchecked.length === 0 ? items : { ...items, unchecked: approval.unchecked, note: UNCHECKED_NOTE }
        return { ...(ok ? {} : { isError: true }), content: [{ type: "text", text: JSON.stringify(told) }] }
      }
      if (reply.isError === true) {
        deps.finished(id, reply.text, write ? { ok: false } : undefined)
        return errorResult(reply.text)
      }
      // A read's row keeps the line it started with; a write's says what it did.
      if (write) deps.finished(id, writeLine(reply.text), { ok: true, ...(reply.ref ? { ref: reply.ref } : {}) })
      return { content: [{ type: "text", text: reply.text }], ...(reply.data === undefined ? {} : { structuredContent: reply.data }) }
    },
  }))
