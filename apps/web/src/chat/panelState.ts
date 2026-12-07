// Pure rules for the docked chat panel (CEL-153): open/closed persistence, width limits, shortcut,
// thread title fallback, rename validation, search filter, scope reset, escape gating and Try again payload.
import { MAX_TITLE, type ChatCommand, type ChatItem, type ChatPage, type ChatState } from "@cello/domain/chat"
import type { WidthRule } from "@cello/ui"
import { popupTakesEscape } from "../lib/escape.ts"
import { useStored, writeStored } from "../lib/storage.ts"

export const CHAT_OPEN_KEY = "cello:chat-open"
export const CHAT_WIDTH_KEY = "cello:chat-width"
/** ⌘E on a Mac, Ctrl+E elsewhere: toggles the panel on a board page. */
export const CHAT_SHORTCUT = "mod+e"

/** In px. Starts at 380px as approved in comp.html. */
export const CHAT_WIDTH: WidthRule = { initial: 380, min: 320, max: 640, minRest: 360, step: 32 }

export const readChatOpen = (stored: string | null): boolean => stored === "1"
export const writeChatOpen = (open: boolean): string => (open ? "1" : "0")

/** Whether the panel is open on board pages, saved on this device: every place that lays it out follows a change. */
export const useChatOpen = (): boolean => readChatOpen(useStored(CHAT_OPEN_KEY))
export const setChatOpen = (open: boolean): void => writeStored(CHAT_OPEN_KEY, writeChatOpen(open))

/**
 * Settings → Labs → Floating chat (CEL-252): on a board page the chat floats over the board instead of taking a
 * column. Folded, it is a bar at the bottom centre; open (the same `cello:chat-open` as the panel), a thread above it.
 * Off unless turned on; saved on this device.
 */
export const CHAT_FLOATING_KEY = "cello:labs:floating-chat"
export const readChatFloating = (stored: string | null): boolean => stored === "1"
export const writeChatFloating = (on: boolean): string => (on ? "1" : "0")
export const useChatFloating = (): boolean => readChatFloating(useStored(CHAT_FLOATING_KEY))
export const setChatFloating = (on: boolean): void => writeStored(CHAT_FLOATING_KEY, writeChatFloating(on))

/**
 * Which side of the board the chat sits on: the panel on a board page, and the thread beside the docked board in
 * Chat home. Left unless you chose right (Settings → Chat, or the panel's own button); saved on this device.
 */
export type ChatSide = "left" | "right"
export const CHAT_SIDE_KEY = "cello:chat-side"
export const readChatSide = (stored: string | null): ChatSide => (stored === "right" ? "right" : "left")
export const otherSide = (side: ChatSide): ChatSide => (side === "left" ? "right" : "left")
export const useChatSide = (): ChatSide => readChatSide(useStored(CHAT_SIDE_KEY))
export const setChatSide = (side: ChatSide): void => writeStored(CHAT_SIDE_KEY, side)

/** What the panel header shows for the current thread: its saved title, else the first user message, else "New chat". */
export const currentThreadTitle = (state: ChatState): string => {
  if (state.sessionId !== null) {
    const found = state.threads.find((t) => t.sessionId === state.sessionId)
    if (found?.title.trim()) return found.title.trim()
  }
  const firstUser = state.items.find((item): item is Extract<ChatItem, { kind: "user" }> => item.kind === "user")
  if (firstUser) {
    const clean = firstUser.text.trim().replaceAll(/\s+/g, " ").slice(0, MAX_TITLE)
    if (clean) return clean
  }
  return "New chat"
}

/** Case-insensitive substring filter over the flat recent-threads list, preserving newest-first order. */
export const filterThreads = (threads: ChatState["threads"], query: string): ChatState["threads"] => {
  const needle = query.trim().toLowerCase()
  if (needle === "") return threads
  return threads.filter((t) => t.title.toLowerCase().includes(needle))
}

/** What "Try again" resends: the last Send command if still in memory, else the last user message with current scope. */
export const retryPayload = (
  lastSend: Extract<ChatCommand, { kind: "send" }> | null,
  items: ReadonlyArray<ChatItem>,
  scope: { readonly workspaceId: string; readonly projectKey: string | null; readonly taskKey: string | null },
): Extract<ChatCommand, { kind: "send" }> | null => {
  if (lastSend) return lastSend
  const lastUser = [...items].reverse().find((item): item is Extract<ChatItem, { kind: "user" }> => item.kind === "user")
  if (!lastUser) return null
  return { kind: "send", text: lastUser.text, ...scope }
}

/** Next title to save on thread rename, or null when empty or unchanged (never cuts an unchanged stored title). */
export const nextThreadTitle = (draft: string, original: string): string | null => {
  const trimmed = draft.trim()
  if (trimmed === "" || trimmed === original.trim()) return null
  return trimmed.slice(0, MAX_TITLE).trim() || null
}

/** Keeps an explicit project pick (including All projects) across pages of the same project; resets only when the project key changes. */
export const syncPickedProject = (
  current: { readonly route: string; readonly key: string | null },
  routeProjectKey: string,
): { readonly route: string; readonly key: string | null } => {
  const normalized = routeProjectKey.toUpperCase()
  return current.route.toUpperCase() === normalized ? current : { route: normalized, key: normalized }
}

const BLOCKS_CHAT_ESCAPE = '[data-side-panel="viewer"], [data-side-panel="task"]:not([hidden]), [data-moving]'

/**
 * Whether Esc stops a running chat turn: only when focus is inside the chat panel (and no popup is open),
 * or on body with nothing else open (no popup, viewer, open task panel, or card keyboard move).
 */
export const chatTakesEscape = (
  target: Node | null,
  panel: { readonly contains: (node: Node | null) => boolean } | null,
  doc: Pick<Document, "querySelector"> & { readonly body: Node | null; readonly documentElement: Node | null },
): boolean => {
  if (popupTakesEscape(doc)) return false
  if (target !== null && panel?.contains(target) === true) return true
  const onBody = target === null || target === doc.body || target === doc.documentElement
  if (!onBody) return false
  return doc.querySelector(BLOCKS_CHAT_ESCAPE) === null
}

/** Whether Esc folds the floating chat back to its bar (CEL-252): only from inside it, after any open popup. */
export const floatingFoldsOnEscape = (
  target: Node | null,
  panel: { readonly contains: (node: Node | null) => boolean } | null,
  doc: Pick<Document, "querySelector">,
): boolean => target !== null && panel?.contains(target) === true && !popupTakesEscape(doc)

/**
 * The page the chat is sent from (CEL-252): the milestone or doc in the route, when the chat is set to that page's
 * project. A task beside a milestone page keeps the milestone; "No milestone" is no page.
 */
export const pageContextOf = (
  route: { readonly projectKey?: string; readonly milestoneId?: string; readonly slug?: string },
  chatProjectKey: string | null,
): ChatPage | null => {
  if (route.projectKey === undefined || chatProjectKey === null || route.projectKey.toUpperCase() !== chatProjectKey.toUpperCase()) return null
  if (route.milestoneId !== undefined && route.milestoneId !== "none") return { kind: "milestone", id: route.milestoneId }
  if (route.slug !== undefined) return { kind: "doc", slug: route.slug }
  return null
}
