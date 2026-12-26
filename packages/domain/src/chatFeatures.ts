// What a board page and the desktop app tell each other about the chat (CEL-241). A board bundle and the app update
// apart: the app says what it serves (`chat.features`), and a page says what it knows when it listens. A page that
// says nothing is from before MCP servers, folds every event it gets and breaks on a kind it doesn't know, so it
// gets none of these. Kept free of imports: the sandboxed preload bundles it.

/**
 * The MCP servers and custom instructions: their events, and Settings' switches sent one at a time (`switchMcpServer`).
 * Not "mcp", which an earlier build of this feature said while it took the whole list at once.
 */
export const MCP_FEATURE = "mcp-switch"

/** Tools always allowed (CEL-253): the `mcpToolsChanged` event, and the `allowMcpTool` command a card and Settings send. */
export const TOOLS_FEATURE = "mcp-tools"

/** Full access (CEL-257): the approval mode `full`, in `setApprovalMode`, `approvalModeChanged` and a snapshot's state. */
export const FULL_FEATURE = "full-access"

/** What this build's chat knows. */
export const CHAT_FEATURES: ReadonlyArray<string> = [MCP_FEATURE, TOOLS_FEATURE, FULL_FEATURE]

/** The events only a page that knows a feature gets, by kind. */
const GATED = new Map<string, string>([
  ["instructionsChanged", MCP_FEATURE],
  ["mcpServers", MCP_FEATURE],
  ["mcpServersChanged", MCP_FEATURE],
  ["mcpToolsChanged", TOOLS_FEATURE],
])

/** Whether an event of `kind` goes to a listener that said it knows `features` (anything else: it said nothing). */
export const reaches = (kind: string, features: unknown): boolean => {
  const needs = GATED.get(kind)
  return needs === undefined || knows(features, needs)
}

const knows = (features: unknown, feature: string): boolean => Array.isArray(features) && features.includes(feature)

/** The mode a page that said `features` can show: one from before Full access looks modes up by name and has none for `full`. */
const modeFor = (mode: string, features: unknown): string => (mode === "full" && !knows(features, FULL_FEATURE) ? "auto" : mode)

/** The chat's state for a page that said it knows `features`: with `auto` in place of a `full` it doesn't know. */
export const stateFor = <S extends { readonly approvalMode: string }>(state: S, features: unknown): S => ({ ...state, approvalMode: modeFor(state.approvalMode, features) })

/** The event a listener that said `features` gets, its approval mode one it knows, or null for one it gets none of. */
export const eventFor = <E extends { readonly kind: string; readonly mode?: string; readonly state?: { readonly approvalMode: string } }>(event: E, features: unknown): E | null => {
  if (!reaches(event.kind, features)) return null
  if (event.kind === "approvalModeChanged" && event.mode !== undefined) return { ...event, mode: modeFor(event.mode, features) }
  if (event.kind === "snapshot" && event.state !== undefined) return { ...event, state: stateFor(event.state, features) }
  return event
}
