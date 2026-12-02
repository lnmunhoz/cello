// Settings → Chat's MCP server switches (CEL-241). Each flip sends one change (`switchMcpServer`); the app applies it
// to the servers as they stand and answers with them (`mcpServersChanged`). A flip that opens the app's dialog shows
// as flipped and leaves every switch disabled until the app answers, so nothing is sent behind a question still open.
import { MAX_MCP_SERVERS, type ServerChoice, type ServerSwitch, widened, withSwitch } from "@cello/domain/chat"

/** Whether the app asks in its dialog before `change` goes ahead: it turns a server on, or lets its reads run. */
export const asksFirst = (choice: ServerChoice, change: ServerSwitch): boolean => {
  const { on, reads } = widened(choice, withSwitch(choice, change))
  return on.length > 0 || reads.length > 0
}

/** What the switches show: what the app says, with the flip waiting on its dialog. */
export const shownChoice = (confirmed: ServerChoice, waiting: ServerSwitch | null): ServerChoice =>
  waiting === null ? confirmed : withSwitch(confirmed, waiting)

/** Whether `name`'s switches can be flipped: none while a dialog waits, and none switched on past the most servers. */
export const switchable = (confirmed: ServerChoice, name: string, waiting: ServerSwitch | null): boolean =>
  waiting === null && (confirmed.names.includes(name) || confirmed.names.length < MAX_MCP_SERVERS)
