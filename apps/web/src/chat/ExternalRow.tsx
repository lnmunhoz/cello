// A call to one of the user's MCP servers in the chat stream (CEL-241): "proxy · call_tool_read" and its input on one
// line, then whether it ran or why it didn't. Everything here is text from outside Cello, rendered as text.
import { CircleAlertIcon, PlugIcon } from "lucide-react"
import type { ToolItem } from "./groupItems.ts"

export function ExternalRow({ tool, fresh }: { readonly tool: ToolItem; readonly fresh: boolean }) {
  const failed = tool.ok === false
  return (
    <div
      data-chat-external={tool.toolUseId}
      data-chat-external-state={tool.ok === null ? "running" : failed ? "failed" : "done"}
      className={`grid grid-cols-[16px_1fr] items-start gap-x-2 py-0.5 text-xs text-muted ${fresh ? "chat-enter" : ""}`}
    >
      {failed ? <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" /> : <PlugIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-faint" />}
      <p className="min-w-0 truncate">
        <span className="font-medium text-ink">
          {tool.server} · {tool.tool}
        </span>
        {tool.ok === null ? "…" : null}{" "}
        <span className={failed ? "text-danger" : undefined} title={tool.summary}>
          {tool.summary}
        </span>
      </p>
    </div>
  )
}
