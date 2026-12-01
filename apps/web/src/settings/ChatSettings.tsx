// Settings → Chat (CEL-153), in the desktop app only: whether Cello chat is on, and whether the Claude Code on this
// Mac can run it. The app's main process keeps the switch (<userData>/chat.json) and runs the chat; this shows it.
import type { ChatStatus } from "@cello/domain/chat"
import { chatCommand, useDesktopChat, type ChatStoreState } from "../chat/chatAtom.ts"
import { Button } from "../components/ui/Button.tsx"
import { Switch } from "../components/ui/Switch.tsx"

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

export function ChatSettings({ state }: { state: ChatStoreState }) {
  const { status, detail, claude } = state.chat.status
  const on = status !== "off"
  const line = state.checking ? "Checking…" : STATUS_LINES[status]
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
    </ul>
  )
}
