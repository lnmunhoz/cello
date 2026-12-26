// Shared desktop chat store (CEL-153): one Effect Atom holding the live ChatState for both the docked
// chat panel and Settings → Chat, so only one `celloDesktop.chat.onEvent` subscription ever runs.
// Listens first, buffers events until `snapshot()` resolves, then applies only events with `seq > snapshot.seq`,
// folding every event with `applyChatEvent`. What the app sends is read with `withChatDefaults`, as an older or newer
// desktop app may not have this bundle's approval modes, models or efforts. Adds a quiet `checking` flag while the first status
// probe (or an explicit Retry/Restart/turn-on) is in flight so the UI never flashes "Not running".
import { applyChatEvent, initialChatState, withChatDefaults, type ChatCommand, type ChatEvent, type ChatState } from "@cello/domain/chat"
import { CHAT_FEATURES } from "@cello/domain/chatFeatures"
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
  /** Active chat subscription: probes status once if ChatHost hasn't started yet. */
  readonly atom: Atom.Atom<ChatStoreState | null>
  /** Passive subscription over the same single bridge listener: observes openCard/events without spawning chat. */
  readonly passiveAtom: Atom.Atom<ChatStoreState | null>
  /** Returns false when a command couldn't be dispatched (a Send while busy or not ready, no bridge, or the bridge threw), so the input keeps its text and a card unlocks. */
  readonly command: (command: ChatCommand) => boolean
}

/** Builds a single-subscription chat store over `getBridge` (injectable for unit tests). */
export const createChatStore = (getBridge: () => DesktopChat | undefined, now: () => number = Date.now): ChatStore => {
  let current: ChatStoreState | null = null
  let publish: ((next: ChatStoreState | null) => void) | null = null
  let settled = false
  let probeRequested = false
  let initialProbed = false

  const set = (next: ChatStoreState | null) => {
    current = next
    publish?.(next)
  }

  const passiveAtom = Atom.make<ChatStoreState | null>((get) => {
    const bridge = getBridge()
    if (!bridge) return null
    let alive = true
    settled = false
    let lastSeq = 0
    const buffered: DesktopChatEvent[] = []
    publish = (next) => {
      if (alive) get.setSelf(next)
    }

    const fold = (prev: ChatStoreState, event: ChatEvent): ChatStoreState => {
      const chat = withChatDefaults(applyChatEvent(prev.chat, event))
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
    }, CHAT_FEATURES)

    const settleFailure = () => {
      if (!alive) return
      settled = true
      buffered.length = 0
      set({ chat: snapshotFailed(), checking: false, checkedAt: now(), lastSend: null, pendingSend: null })
    }

    void bridge.snapshot(CHAT_FEATURES).then(
      (snap) => {
        if (!alive) return
        if (!snap) return settleFailure()
        settled = true
        lastSeq = snap.seq
        const pending = buffered.splice(0)
        let next: ChatStoreState = {
          chat: withChatDefaults(snap.state),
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
        if (probeRequested && !initialProbed && isUncheckedInitial(next.chat)) {
          initialProbed = true
          set({ ...next, checking: true, checkedAt: null })
          bridge.command({ kind: "status" })
        } else {
          if (!isUncheckedInitial(next.chat)) initialProbed = true
          set(next)
        }
      },
      () => settleFailure(),
    )

    get.addFinalizer(() => {
      alive = false
      settled = false
      probeRequested = false
      initialProbed = false
      publish = null
      current = null
      off()
    })

    return null
  }).pipe(Atom.keepAlive)

  const atom = Atom.make<ChatStoreState | null>((get) => {
    probeRequested = true
    const value = get(passiveAtom)
    if (settled && !initialProbed && value !== null && !value.checking && isUncheckedInitial(value.chat)) {
      initialProbed = true
      const next: ChatStoreState = { ...value, checking: true, checkedAt: null }
      set(next)
      getBridge()?.command({ kind: "status" })
      return next
    }
    return value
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
    try {
      bridge.command(cmd)
    } catch {
      // The bridge is gone (the window is closing): nothing was sent, so a Send keeps no pending message.
      if (cmd.kind === "send" && current !== null) set({ ...current, pendingSend: null })
      return false
    }
    return true
  }

  return { atom, passiveAtom, command }
}

const store = createChatStore(() => window.celloDesktop?.chat)

/** The app's shared desktop chat atom. Null outside the desktop app or until the initial snapshot settles. */
export const chatAtom = store.atom

/** Passive desktop chat atom for shell chrome (e.g. sidebar waiting badge) that shouldn't spawn chat on startup. */
export const chatPassiveAtom = store.passiveAtom

/** Sends a ChatCommand to Electron main and updates optimistic store flags (`checking`, `lastSend`). */
export const chatCommand = store.command

/** Whether the desktop chat bridge is available in this window (false in a plain browser). */
export const hasDesktopChat = (): boolean => window.celloDesktop?.chat !== undefined

/** Reads the shared desktop chat store (one subscription shared across the panel, Chat home, and Settings → Chat). */
export const useDesktopChat = (): ChatStoreState | null => useAtomValue(chatAtom)

/** True when a live chat approval card is waiting for the user (does not spawn chat on its own). */
export const useChatWaiting = (): boolean => useAtomValue(chatPassiveAtom, (s) => s !== null && s.chat.openCard !== null)
