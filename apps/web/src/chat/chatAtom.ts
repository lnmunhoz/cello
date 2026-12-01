// Shared desktop chat store (CEL-153): one Effect Atom holding the live ChatState for both the docked
// chat panel and Settings → Chat, so only one `celloDesktop.chat.onEvent` subscription ever runs.
// Listens first, buffers events until `snapshot()` resolves, then applies only events with `seq > snapshot.seq`,
// folding every event with `applyChatEvent`. Adds a quiet `checking` flag while the first status
// probe (or an explicit Retry/Restart/turn-on) is in flight so the UI never flashes "Not running".
import { applyChatEvent, initialChatState, type ChatCommand, type ChatEvent, type ChatState } from "@cello/domain/chat"
import { useAtomValue } from "@effect/atom-react"
import * as Atom from "effect/reactivity/Atom"
import type { DesktopChat, DesktopChatEvent } from "../lib/desktop.ts"

export interface ChatStoreState {
  readonly chat: ChatState
  /** True while waiting for the first status check or an explicit Retry/Restart/turn-on. */
  readonly checking: boolean
  /** Timestamp (ms) of the latest status event received. */
  readonly checkedAt: number | null
  /** Last message sent from this page, so "Try again" can resend it. */
  readonly lastSend: Extract<ChatCommand, { kind: "send" }> | null
  /** Message just sent, before `userMessage` / `error` / non-ready `status` arrives, so UI shows it right away. */
  readonly pendingSend: string | null
}

/** True when ChatHost hasn't run a child yet (fresh initial state, not a crash or stop). */
const isUncheckedInitial = (s: ChatState): boolean =>
  s.status.status === "stopped" &&
  s.status.detail === null &&
  s.status.claude === null &&
  s.error === null &&
  s.items.length === 0 &&
  s.sessionId === null &&
  s.threads.length === 0

const snapshotFailed = (): ChatState => ({
  ...initialChatState,
  status: { status: "cannot-start", detail: "Couldn't connect to Cello chat.", claude: null },
})

export interface ChatStore {
  readonly atom: Atom.Atom<ChatStoreState | null>
  /** Returns false when a Send couldn't be dispatched (busy, not ready, or no bridge), so the input keeps its text. */
  readonly command: (command: ChatCommand) => boolean
}

/** Builds a single-subscription chat store over `getBridge` (injectable for unit tests). */
export const createChatStore = (getBridge: () => DesktopChat | undefined, now: () => number = Date.now): ChatStore => {
  let current: ChatStoreState | null = null
  let publish: ((next: ChatStoreState | null) => void) | null = null

  const set = (next: ChatStoreState | null) => {
    current = next
    publish?.(next)
  }

  const atom = Atom.make<ChatStoreState | null>((get) => {
    const bridge = getBridge()
    if (!bridge) return null
    let alive = true
    let settled = false
    let lastSeq = 0
    const buffered: DesktopChatEvent[] = []
    publish = (next) => {
      if (alive) get.setSelf(next)
    }

    const fold = (prev: ChatStoreState, event: ChatEvent): ChatStoreState => {
      const chat = applyChatEvent(prev.chat, event)
      if (event.kind === "snapshot") {
        // Keep checking across ChatHost.#ensure()'s immediate snapshot until a status event arrives.
        return {
          chat,
          checking: prev.checking,
          checkedAt: prev.checking ? prev.checkedAt : null,
          lastSend: null,
          pendingSend: null,
        }
      }
      const checking =
        event.kind === "status" || (event.kind === "error" && event.error === "child-exited") ? false : prev.checking
      const checkedAt = event.kind === "status" ? now() : prev.checkedAt
      const lastSend = event.kind === "threadOpened" ? null : prev.lastSend
      const clearPending =
        event.kind === "userMessage" ||
        event.kind === "error" ||
        event.kind === "threadOpened" ||
        event.kind === "turnEnded" ||
        (event.kind === "status" && event.status !== "ready")
      const pendingSend = clearPending ? null : prev.pendingSend
      return { chat, checking, checkedAt, lastSend, pendingSend }
    }

    // Listen before asking for the snapshot: buffer until it lands, then apply only events with seq > snapshot.seq.
    const off = bridge.onEvent((entry) => {
      if (!alive) return
      if (!settled) {
        buffered.push(entry)
        return
      }
      if (current === null || entry.seq <= lastSeq) return
      lastSeq = entry.seq
      set(fold(current, entry.event))
    })

    const settleFailure = () => {
      if (!alive) return
      settled = true
      buffered.length = 0
      set({ chat: snapshotFailed(), checking: false, checkedAt: now(), lastSend: null, pendingSend: null })
    }

    void bridge.snapshot().then(
      (snap) => {
        if (!alive) return
        if (!snap) return settleFailure()
        settled = true
        lastSeq = snap.seq
        const pending = buffered.splice(0)
        let next: ChatStoreState = {
          chat: snap.state,
          checking: false,
          checkedAt: snap.state.status.status === "off" || isUncheckedInitial(snap.state) ? null : now(),
          lastSend: null,
          pendingSend: null,
        }
        for (const entry of pending) {
          if (entry.seq <= lastSeq) continue
          lastSeq = entry.seq
          next = fold(next, entry.event)
        }
        if (isUncheckedInitial(next.chat)) {
          set({ ...next, checking: true, checkedAt: null })
          bridge.command({ kind: "status" })
        } else {
          set(next)
        }
      },
      () => settleFailure(),
    )

    get.addFinalizer(() => {
      alive = false
      publish = null
      current = null
      off()
    })

    return null
  }).pipe(Atom.keepAlive)

  const command = (cmd: ChatCommand): boolean => {
    const bridge = getBridge()
    if (!bridge) return false
    if (cmd.kind === "send") {
      if (
        current === null ||
        current.pendingSend !== null ||
        current.chat.running ||
        current.chat.openCard !== null ||
        current.chat.status.status !== "ready" ||
        current.chat.mode !== "live"
      ) {
        return false
      }
      set({ ...current, lastSend: cmd, pendingSend: cmd.text })
    } else if (current !== null) {
      if (cmd.kind === "status" || (cmd.kind === "setEnabled" && cmd.on)) {
        set({ ...current, checking: true })
      } else if (cmd.kind === "stop" && current.pendingSend !== null && !current.chat.running) {
        set({ ...current, pendingSend: null })
      }
    }
    bridge.command(cmd)
    return true
  }

  return { atom, command }
}

const store = createChatStore(() => window.celloDesktop?.chat)

/** The app's shared desktop chat atom. Null outside the desktop app or until the initial snapshot settles. */
export const chatAtom = store.atom

/** Sends a ChatCommand to Electron main and updates optimistic store flags (`checking`, `lastSend`). */
export const chatCommand = store.command

/** Whether the desktop chat bridge is available in this window (false in a plain browser). */
export const hasDesktopChat = (): boolean => window.celloDesktop?.chat !== undefined

/** Reads the shared desktop chat store (one subscription shared across the panel and Settings → Chat). */
export const useDesktopChat = (): ChatStoreState | null => useAtomValue(chatAtom)
