// Settings → Chat (CEL-153), in the desktop app only: whether Cello chat is on, and whether the Claude Code on this
// Mac can run it. The app's main process keeps the switch (<userData>/chat.json) and runs the chat; this shows it.
// Which side of the board the chat sits on is kept in this browser (`cello:chat-side`), like the search layout.
// The MCP servers chat may use and the custom instructions (CEL-241) are kept there too; the list of servers comes
// from the chat child, which reads Claude Code's user config. Under each server, the tools always allowed from a
// card (CEL-253), each with Remove.
import { type ChatState, type ChatStatus, MAX_INSTRUCTIONS, MAX_MCP_SERVERS, MCP_FLOOR, type McpServerInfo, type ServerChoice, type ServerSwitch } from "@cello/domain/chat"
import { MCP_FEATURE, TOOLS_FEATURE } from "@cello/domain/chatFeatures"
import { Button, Field, SegmentedControl, SegmentedControlItem, Switch, Textarea } from "@cello/ui"
import { PanelLeftIcon, PanelRightIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { chatCommand, useDesktopChat, type ChatStoreState } from "../chat/chatAtom.ts"
import { readChatSide, setChatSide, useChatSide } from "../chat/panelState.ts"
import { asksFirst, shownChoice, switchable } from "./serverChoice.ts"

export { useDesktopChat }

const STATUS_LINES: Readonly<Record<ChatStatus, string>> = {
  ready: "Ready",
  "signed-out": "Claude Code is signed out",
  "not-found": "Claude Code not found",
  outdated: "Claude Code is too old",
  "cannot-start": "Cello chat can't start",
  stopped: "Not running",
  off: "Off",
}

/** What each server's row says of it; nothing for one switched off. */
const SERVER_LINES: Readonly<Record<McpServerInfo["status"], string>> = {
  off: "",
  waiting: "Loads with your next message",
  connected: "Connected",
  pending: "Connecting",
  failed: "Didn't connect",
  "needs-auth": "Needs sign-in: run claude in a terminal",
  unsupported: "Not supported",
  reserved: "Named cello, Cello's own: rename it to use it",
  missing: "No longer in Claude Code's config",
  outdated: `Needs Claude Code ${MCP_FLOOR} or later`,
}

/** The count shows from here up to the cap. */
const COUNT_FROM = MAX_INSTRUCTIONS - 1_000

export function ChatSettings({ state }: { state: ChatStoreState }) {
  const { status, detail, claude } = state.chat.status
  const on = status !== "off"
  const line = state.checking ? "Checking…" : STATUS_LINES[status]
  // An app from before CEL-241 says nothing of what its chat knows, and has neither.
  const knowsMcp = window.celloDesktop?.chat?.features?.includes(MCP_FEATURE) === true
  return (
    <ul className="divide-y divide-line rounded-lg border border-line" data-chat-settings>
      <li className="px-3 py-2.5">
        <label className="flex items-center justify-between gap-3 text-[13px]">
          <span className="font-medium">Use Cello chat</span>
          <Switch checked={on} onCheckedChange={(next) => chatCommand({ kind: "setEnabled", on: next })} />
        </label>
        <p className="mt-1 text-[13px] text-muted">
          Chat asks the board in plain words. It runs the Claude Code installed on this Mac, signed in with its own account.
        </p>
      </li>
      {on ? (
        <li className="flex items-center gap-3 px-3 py-2.5 text-[13px]">
          <div className="min-w-0 flex-1">
            <p className="font-medium" data-chat-status>
              {line}
            </p>
            {claude ? <p className="text-muted">Claude Code {claude.version} at {claude.path}</p> : null}
            {!state.checking && detail ? <p className="text-muted">{detail}</p> : null}
          </div>
          <Button size="sm" disabled={state.checking} onClick={() => chatCommand({ kind: "status" })}>
            Retry
          </Button>
        </li>
      ) : null}
      {on ? (
        <li className="flex items-center justify-between gap-3 px-3 py-2.5 text-[13px]">
          <div className="min-w-0 flex-1">
            <p className="font-medium">Chat side</p>
            <p className="text-muted">Which side of the board the chat opens on. The task pane stays on the right.</p>
          </div>
          <ChatSidePicker />
        </li>
      ) : null}
      {on && !knowsMcp ? (
        <li className="px-3 py-2.5 text-[13px] text-muted" data-chat-app-outdated="">
          Update the Cello app to use MCP servers and custom instructions.
        </li>
      ) : null}
      {on && knowsMcp ? <McpServers chat={state.chat} /> : null}
      {on && knowsMcp ? <Instructions saved={state.chat.instructions} /> : null}
    </ul>
  )
}

function ChatSidePicker() {
  const side = useChatSide()
  return (
    <SegmentedControl
      aria-label="Chat side"
      data-chat-side-setting=""
      value={side}
      onValueChange={(value) => value && setChatSide(readChatSide(String(value)))}
    >
      <SegmentedControlItem value="left">
        <PanelLeftIcon aria-hidden className="size-3.5" />
        Left
      </SegmentedControlItem>
      <SegmentedControlItem value="right">
        <PanelRightIcon aria-hidden className="size-3.5" />
        Right
      </SegmentedControlItem>
    </SegmentedControl>
  )
}

function McpServers({ chat }: { chat: ChatState }) {
  // The list as Claude Code's config has it now, each time the page opens.
  useEffect(() => {
    chatCommand({ kind: "refreshMcpServers" })
  }, [])
  // The app answers each flip with the servers as they stand. A flip that opens its dialog shows as flipped, and
  // every switch waits for the answer: a cancel says the servers as they were, so that switch goes back.
  const confirmed: ServerChoice = { names: chat.mcpServers, reads: chat.mcpReads }
  const [heard, setHeard] = useState(confirmed)
  const [waiting, setWaiting] = useState<ServerSwitch | null>(null)
  if (heard.names !== chat.mcpServers || heard.reads !== chat.mcpReads) {
    setHeard(confirmed)
    setWaiting(null)
  }
  const shown = shownChoice(confirmed, waiting)
  // An app from before CEL-253 has no tools always allowed.
  const knowsTools = window.celloDesktop?.chat?.features?.includes(TOOLS_FEATURE) === true
  const flip = (change: ServerSwitch) => {
    if (asksFirst(confirmed, change)) setWaiting(change)
    chatCommand({ kind: "switchMcpServer", ...change })
  }
  return (
    <li className="px-3 py-2.5 text-[13px]" data-chat-mcp-servers="">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">MCP servers</p>
          <p className="text-muted">
            From Claude Code&apos;s user config, not a project&apos;s .mcp.json or plugins. Every call asks you first, in Auto too, unless you let a
            server&apos;s reads run without asking, or check &quot;Always run it without asking&quot; on a tool&apos;s card. In Full access no call
            asks. A server switched on loads with your next message.
          </p>
        </div>
        <Button size="sm" onClick={() => chatCommand({ kind: "refreshMcpServers" })}>
          Refresh
        </Button>
      </div>
      {chat.servers === null ? (
        <p className="mt-2 text-muted">Looking for servers…</p>
      ) : chat.servers.length === 0 ? (
        <p className="mt-2 text-muted" data-chat-mcp-empty="">
          Claude Code has no MCP servers in its user config. Add one with claude mcp add --scope user, then Refresh.
        </p>
      ) : (
        <>
          {confirmed.names.length >= MAX_MCP_SERVERS ? (
            <p className="mt-2 text-muted" data-chat-mcp-full="">
              Chat can use at most {MAX_MCP_SERVERS} servers. Switch one off to turn on another.
            </p>
          ) : null}
          <ul className="mt-2 divide-y divide-line rounded-md border border-line">
            {chat.servers.map((server) => {
              const usable = server.status !== "unsupported" && server.status !== "reserved"
              const checked = shown.names.includes(server.name)
              const line = SERVER_LINES[server.status]
              const bad = server.status === "failed" || server.status === "needs-auth" || server.status === "missing" || server.status === "outdated"
              return (
                <li key={server.name} className="px-2.5 py-2" data-chat-mcp-server={server.name} data-status={server.status}>
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate">
                        <span className="font-medium">{server.name}</span>
                        {server.transport ? (
                          <span className="text-muted">
                            {" "}
                            · {server.transport}
                            {server.summary ? ` · ${server.summary}` : ""}
                          </span>
                        ) : null}
                      </p>
                      {line ? <p className={bad ? "text-danger" : "text-muted"}>{line}</p> : null}
                    </div>
                    <Switch
                      aria-label={`Use ${server.name} in chat`}
                      checked={checked}
                      disabled={(!usable && !checked) || !switchable(confirmed, server.name, waiting)}
                      onCheckedChange={(next) => flip({ name: server.name, which: "server", on: next })}
                    />
                  </div>
                  {checked ? (
                    <div className="mt-2 border-t border-line pt-2" data-chat-mcp-reads="">
                      <label className="flex items-center justify-between gap-3">
                        <span>Reads run without asking</span>
                        <Switch
                          checked={shown.reads.includes(server.name)}
                          disabled={!switchable(confirmed, server.name, waiting)}
                          onCheckedChange={(next) => flip({ name: server.name, which: "reads", on: next })}
                        />
                      </label>
                      <p className="text-muted">
                        A read can still send data out, for example by fetching a web address. Turn this on only for servers you trust.
                      </p>
                    </div>
                  ) : null}
                  {checked && knowsTools ? <AllowedTools server={server.name} tools={chat.mcpTools} /> : null}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </li>
  )
}

/** The tools of `server` that run without a card (CEL-253): each comes off with Remove, which asks nothing. */
function AllowedTools({ server, tools }: { server: string; tools: ChatState["mcpTools"] }) {
  const mine = tools.filter((t) => t.server === server)
  if (mine.length === 0) return null
  return (
    <div className="mt-2 border-t border-line pt-2" data-chat-mcp-tools="">
      <p>Run without asking</p>
      <ul className="mt-1 space-y-1">
        {mine.map(({ tool }) => (
          <li key={tool} className="flex items-center justify-between gap-3" data-chat-mcp-tool={tool}>
            <span className="min-w-0 truncate font-mono text-xs">{tool}</span>
            <Button variant="secondary" size="sm" onClick={() => chatCommand({ kind: "allowMcpTool", server, tool, on: false })}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-muted">Each call runs at once, without a card, whatever the server says the tool does.</p>
    </div>
  )
}

/** Saved on blur or with Save, once each; a saved text that arrives replaces the draft only when nothing was typed since. */
function Instructions({ saved }: { saved: string }) {
  const [draft, setDraft] = useState(saved)
  // The text last sent or heard: what the draft is compared with.
  const [base, setBase] = useState(saved)
  const [heard, setHeard] = useState(saved)
  if (heard !== saved) {
    setHeard(saved)
    setBase(saved)
    if (draft === base) setDraft(saved)
  }
  const save = () => {
    if (draft === base) return
    chatCommand({ kind: "setInstructions", text: draft })
    setBase(draft)
  }
  return (
    <li className="px-3 py-2.5 text-[13px]" data-chat-instructions="">
      <p className="font-medium">Custom instructions</p>
      <p className="mb-2 text-muted">Added after Cello&apos;s own rules, which always come first. Applies from your next message.</p>
      <Field
        label="Instructions"
        hint={draft.length >= COUNT_FROM ? `${draft.length.toLocaleString("en-US")} of ${MAX_INSTRUCTIONS.toLocaleString("en-US")} characters` : undefined}
      >
        <Textarea
          value={draft}
          maxLength={MAX_INSTRUCTIONS}
          placeholder="Answer in Portuguese. Keep replies short."
          onChange={(e) => setDraft(e.currentTarget.value)}
          onBlur={save}
        />
      </Field>
      <div className="mt-2 flex justify-end">
        <Button variant="primary" size="sm" disabled={draft === base} onClick={save}>
          Save
        </Button>
      </div>
    </li>
  )
}
