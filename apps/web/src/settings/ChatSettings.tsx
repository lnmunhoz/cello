// Settings → Chat (CEL-153), in the desktop app only: whether Cello chat is on, and whether the Claude Code on this
// Mac can run it. The app's main process keeps the switch (<userData>/chat.json) and runs the chat; this shows it.
import { applyChatEvent, type ChatCommand, type ChatState, type ChatStatus } from "@cello/domain/chat"
import { useEffect, useState } from "react"
import { Button } from "../components/ui/Button.tsx"
import { Switch } from "../components/ui/Switch.tsx"

/** The chat's state, live, asking for its status once (which starts it when it's on); null outside the desktop app. */
export const useDesktopChat = (): ChatState | null => {
  const [state, setState] = useState<ChatState | null>(null)
  useEffect(() => {
    const chat = window.celloDesktop?.chat
    if (!chat) return
    let live = true
    // Listen first, then take the snapshot: events before it are in it, events after it fold onto it.
    let seq = 0
    const off = chat.onEvent((entry) => {
      if (entry.seq <= seq) return
      seq = entry.seq
      setState((current) => (current ? applyChatEvent(current, entry.event) : current))
    })
    void chat.snapshot().then((snapshot) => {
      if (!live || !snapshot) return
      seq = snapshot.seq
      setState(snapshot.state)
    })
    chat.command({ kind: "status" })
    return () => {
      live = false
      off()
    }
  }, [])
  return state
}

const chatCommand = (command: ChatCommand) => window.celloDesktop?.chat?.command(command)

const STATUS_LINES: Readonly<Record<ChatStatus, string>> = {
  ready: "Ready",
  "signed-out": "Claude Code is signed out",
  "not-found": "Claude Code not found",
  outdated: "Claude Code is too old",
  "cannot-start": "Cello chat can't start",
  stopped: "Not running",
  off: "Off",
}

export function ChatSettings({ state }: { state: ChatState }) {
  const { status, detail, claude } = state.status
  const on = status !== "off"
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
              {STATUS_LINES[status]}
            </p>
            {claude ? <p className="text-muted">Claude Code {claude.version} at {claude.path}</p> : null}
            {detail ? <p className="text-muted">{detail}</p> : null}
          </div>
          <Button size="sm" onClick={() => chatCommand({ kind: "status" })}>
            Retry
          </Button>
        </li>
      ) : null}
    </ul>
  )
}
