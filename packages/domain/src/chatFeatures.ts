// What a board page and the desktop app tell each other about the chat (CEL-241). A board bundle and the app update
// apart: the app says what it serves (`chat.features`), and a page says what it knows when it listens. A page that
// says nothing is from before MCP servers, folds every event it gets and breaks on a kind it doesn't know, so it
// gets none of these. Kept free of imports: the sandboxed preload bundles it.

/**
 * The MCP servers and custom instructions: their events, and Settings' switches sent one at a time (`switchMcpServer`).
 * Not "mcp", which an earlier build of this feature said while it took the whole list at once.
 */
export const MCP_FEATURE = "mcp-switch"

/** What this build's chat knows. */
export const CHAT_FEATURES: ReadonlyArray<string> = [MCP_FEATURE]

const MCP_EVENTS: ReadonlySet<string> = new Set(["instructionsChanged", "mcpServers", "mcpServersChanged"])

/** Whether an event of `kind` goes to a listener that said it knows `features` (anything else: it said nothing). */
export const reaches = (kind: string, features: unknown): boolean =>
  !MCP_EVENTS.has(kind) || (Array.isArray(features) && features.includes(MCP_FEATURE))
