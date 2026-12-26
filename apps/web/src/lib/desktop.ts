// The Cello desktop app (apps/desktop) shows the board in its own window, with a browser panel on the
// right that loads outside sites top-level, so it can show pages that refuse to be framed (claude.ai
// artifacts, `frame-ancestors 'self'`). Its preload exposes `window.celloDesktop`. Cello's own pages,
// text files, images and videos open in the board's own side panel (apps/web/src/viewer) either way;
// in a plain browser the bridge is missing and outside sites open there too.
import type { ChatCommand, ChatEvent, ChatFileInfo, ChatState } from "@cello/domain/chat"
import type { DesktopBoardCommand, DesktopBoardState } from "@cello/domain/desktopBoard"
import { parseTaskKey } from "@cello/domain/taskKey"
import type { UpdateCommand, UpdateState } from "@cello/release/updates"
import * as Atom from "effect/reactivity/Atom"
import { openImageModal } from "../viewer/imageModal.ts"
import { showInViewer } from "../viewer/store.ts"
import { openTarget, taskRoute, type OpenTarget, type OpenTaskMessage, type ViewerItem } from "../viewer/viewer.ts"
import { isHTMLElement } from "./dom.ts"

/**
 * The desktop app asks for a restart (CEL-75): its own build on disk changed since it started
 * (`updated`), or it runs from a build folder while /Applications has a copy (`elsewhere`). `key`
 * changes when the situation does.
 */
export type DesktopAppNotice =
  | { readonly kind: "updated"; readonly key: string }
  | { readonly kind: "elsewhere"; readonly key: string; readonly running: string }

/** What the desktop app's preload puts on `window.celloDesktop`. Only http(s) URLs are accepted. */
export interface CelloDesktop {
  readonly isDesktop: true
  openPanel(url: string, title?: string): void
  closePanel(): void
  /**
   * Calls `listener` with the app's current notice (null for none) now and on each change, until the
   * returned function is called. Missing in desktop builds before CEL-75, which a newer server's web
   * app can still be loaded into.
   */
  onAppNotice?(listener: (notice: DesktopAppNotice | null) => void): () => void
  /** Quits and starts the app again, from /Applications when it ran from another copy. */
  readonly restartApp?: () => void
  /** The app's update check (CEL-140); missing in desktop builds before it. */
  readonly updates?: DesktopUpdates
  /** Settings → Board: the data folder and port the app's server uses (CEL-149); missing in desktop builds before it. */
  readonly board?: DesktopBoard
  /** Cello chat (CEL-153): missing in a browser and in desktop builds before it, and then chat isn't shown. */
  readonly chat?: DesktopChat
}

/** A chat event relayed from main, stamped with ChatHost's strictly increasing sequence number. */
export interface DesktopChatEvent {
  readonly seq: number
  readonly event: ChatEvent
}

/** Chat state as main has it, stamped with the event sequence number it includes. */
export interface DesktopChatSnapshot {
  readonly seq: number
  readonly state: ChatState
}

/**
 * Cello chat (CEL-153). The app's main process runs `cello chat serve` and keeps the chat's state, folded with
 * `applyChatEvent`. A page listens with `onEvent` first, buffers events until `snapshot` resolves, then folds
 * only events with `seq > snapshot.seq`. Sending `status` starts the chat if it's on.
 */
export interface DesktopChat {
  /** What the app's chat knows (`CHAT_FEATURES`); missing in apps before CEL-241, which have no MCP servers. */
  readonly features?: ReadonlyArray<string>
  /**
   * Calls `listener` with each sequenced event from now on, until the returned function is called. A page passes
   * what it knows, and gets only events and an approval mode it does (`eventFor`).
   */
  onEvent(listener: (entry: DesktopChatEvent) => void, features?: ReadonlyArray<string>): () => void
  /**
   * The state as main has it now and its sequence number; null only for a page that isn't the board. A page passes what
   * it knows here too: one that doesn't say Full access reads it as Auto (CEL-257).
   */
  snapshot(features?: ReadonlyArray<string>): Promise<DesktopChatSnapshot | null>
  command(command: ChatCommand): void
  /**
   * Saves a pasted, dropped or picked file for the next message (CEL-245): its id for the send's `files`, or null when
   * the app refused it. `view`: a smaller JPEG of an image, for the model. Missing in apps before CEL-245.
   */
  attach?(file: { readonly name: string; readonly type: string; readonly bytes: Uint8Array; readonly view?: Uint8Array }): Promise<DesktopChatFile | null>
}

/** A file the app saved for chat: what the composer shows of it, and the id a send names it by. */
export interface DesktopChatFile extends ChatFileInfo {
  readonly id: string
}

/**
 * The desktop app's board (CEL-149): the main process keeps which data folder and port its server uses; the
 * board's Settings shows it and asks for a switch.
 */
export interface DesktopBoard {
  /** Calls `listener` with the current state (when there is one) and on each change, until the returned function is called. */
  onState(listener: (state: DesktopBoardState) => void): () => void
  command(command: DesktopBoardCommand): void
}

/**
 * Cello.app's updates (CEL-140): the main process checks GitHub's releases and keeps the state; the board
 * shows it and sends commands back. A dev build of the app checks nothing, so `onState` never calls.
 */
export interface DesktopUpdates {
  /** Calls `listener` with the current state (when there is one) and on each change, until the returned function is called. */
  onState(listener: (state: UpdateState) => void): () => void
  command(command: UpdateCommand): void
}

declare global {
  interface Window {
    celloDesktop?: CelloDesktop
  }
}

/**
 * A value the desktop app pushes through one of its bridge's `on…(listener)`, as an atom: null outside the app and
 * until it sends one. Its readers share one listener, which ends when the last of them goes.
 */
export const bridgeAtom = <A>(listen: (listener: (value: A) => void) => (() => void) | undefined): Atom.Atom<A | null> =>
  Atom.make<A | null>((get) => {
    // The bridge may answer at once, while this builds; that answer is the first value.
    let building = true
    let first: A | null = null
    const off = listen((value) => {
      if (building) first = value
      else get.setSelf(value)
    })
    building = false
    if (off) get.addFinalizer(off)
    return first
  })

/**
 * What asks the board's window to open something there: a Cello page framed in the side panel, and
 * the desktop app's preload for a `cello://open` link or a ⌘-click to a page on the board. The board
 * decides where it goes (`openRoute`).
 */
export interface OpenMessage {
  readonly type: "cello:open"
  readonly item: OpenTarget
}

/** The image modal, for an image link: just that image, the focus going back to what was clicked. */
const showInModal = (item: ViewerItem) => {
  // No document outside a browser (the unit tests), so no HTMLElement either: it's checked first.
  const active = globalThis.document?.activeElement
  openImageModal([{ url: item.url, title: item.title }], 0, active !== undefined && isHTMLElement(active) ? active : null)
}

/**
 * Opens `target` (its URL absolute, or relative to the board: `/attachments/<id>`, `/CEL/pages/notes`)
 * where viewer.ts's `openRoute` says: an image link in the image modal; a video, a text file or a Cello
 * page in the side panel beside the board; another site in the desktop app's native browser, or the
 * side panel in a browser. False when the URL isn't a web page, so a link's own behavior can take over.
 */
export const openInPanel = (target: OpenTarget): boolean => {
  const origin = window.location.origin
  const framed = window.self !== window.top
  const parent = framed ? (item: OpenTarget) => window.parent.postMessage({ type: "cello:open", item } satisfies OpenMessage, origin) : undefined
  return openTarget(target, { origin, desktop: window.celloDesktop, parent, show: showInViewer, modal: showInModal }) !== null
}

/**
 * Opens task `key` in the main window (see `taskRoute`): with `openHere` (task/openTaskHere.ts) in the
 * main window itself, by asking the main window from a page framed in the viewer. False from a page
 * alone in a panel: the click should follow the task's link, which the desktop app opens on the board.
 */
export const openTask = (key: string, openHere: (task: { projectKey: string; number: number }) => void): boolean => {
  const task = parseTaskKey(key)
  if (!task) return false
  switch (taskRoute({ self: window.self, top: window.top, search: window.location.search })) {
    case "router":
      openHere(task)
      return true
    case "parent":
      window.parent.postMessage({ type: "cello:task", key } satisfies OpenTaskMessage, window.location.origin)
      return true
    case "link":
      return false
  }
}
