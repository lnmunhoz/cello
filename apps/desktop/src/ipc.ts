// IPC between the main process and its two preloads: the board's (window.celloDesktop) and the
// panel toolbar's (window.celloPanel). Main checks each message's sender before acting on it.

/** Board → main: `{ url, title? }`, open a page in the panel. */
export const PANEL_OPEN = "cello:panel-open"
/** Board → main: close the panel. */
export const PANEL_CLOSE = "cello:panel-close"
/**
 * Main → board: a task key (`CEL-3`) clicked in the panel; open that task on the board. The preload
 * hands it to the web app as the `cello:task` message a page framed in its viewer would send.
 */
export const BOARD_OPEN_TASK = "cello:board-open-task"
/**
 * Main → board: a URL on the board's own origin (a `cello://open` link to a Cello page, a ⌘-click to
 * one), to open in the board's side panel, never the browser panel (CEL-60). The preload hands it to
 * the web app as the `cello:open` message a page framed in its viewer would send; the web app decides.
 */
export const BOARD_OPEN = "cello:board-open"

/**
 * Main → board: a `BoardNotice` (src/update/appUpdate.ts), or null, when the window takes focus and
 * after each board load: the app itself was updated, or runs from a build folder (CEL-75).
 */
export const APP_NOTICE = "cello:app-notice"
/** Board → main: restart the app (into /Applications' copy when it runs from another). */
export const APP_RESTART = "cello:app-restart"

/** Main → board: the app's `UpdateState` (packages/release/src/updates.ts), on each change and after each board load (CEL-140). */
export const UPDATE_STATE = "cello:update-state"
/** Board → main: an `UpdateCommand` (check, download, channel, auto-download, acknowledge); main checks it with `parseUpdateCommand`. */
export const UPDATE_COMMAND = "cello:update-command"

/** Main → board: the app's `DesktopBoardState` (packages/domain/src/desktopBoard.ts) for Settings → Board, on each change and after each board load (CEL-149). */
export const BOARD_STATE = "cello:board-state"
/** Board → main: a `DesktopBoardCommand` (switch to another board); main checks it with `parseDesktopBoardCommand`. */
export const BOARD_COMMAND = "cello:board-command"

/** Board → main: a `ChatCommand` (packages/domain/src/chat.ts) for Cello chat (CEL-153); main checks it with `parseChatCommand`. */
export const CHAT_COMMAND = "cello:chat-command"
/** Main → board: a `ChatEvent`, from `cello chat serve` or ChatHost itself. */
export const CHAT_EVENT = "cello:chat-event"
/** Board → main (invoke): a file pasted, dropped or picked into chat (`ChatAttach`, CEL-245); main saves it and answers with its id. */
export const CHAT_ATTACH = "cello:chat-attach"
/** Board → main (invoke): the `ChatState` ChatHost keeps, so a page loaded mid-chat starts where it is. */
export const CHAT_SNAPSHOT = "cello:chat-snapshot"

/** Toolbar → main: a button or the address field. */
export const CHROME_COMMAND = "cello:chrome-command"
/** Toolbar → main: dragging the panel's left edge, with the pointer's screen x. */
export const CHROME_RESIZE = "cello:chrome-resize"
/** Main → toolbar: what the page shows now. */
export const PANEL_STATE = "cello:panel-state"
/** Main → toolbar: put the cursor in the address field. */
export const FOCUS_ADDRESS = "cello:focus-address"

export type ChromeCommand =
  | { readonly kind: "back" | "forward" | "reload" | "stop" | "external" | "close" }
  | { readonly kind: "navigate"; readonly address: string }

export interface ResizeMessage {
  readonly phase: "start" | "move" | "end"
  readonly screenX: number
}

export interface PanelState {
  /** Whether the panel is showing; the toolbar mirrors it on <html data-panel>. */
  readonly open: boolean
  readonly url: string
  readonly title: string
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly loading: boolean
}

/** What the toolbar's preload exposes as `window.celloPanel`. */
export interface CelloPanelBridge {
  command(command: ChromeCommand): void
  resize(message: ResizeMessage): void
  onState(listener: (state: PanelState) => void): void
  onFocusAddress(listener: () => void): void
}

/** Find bar → main: a search to run, a step through its matches, or closing the bar (CEL-203). */
export const FIND_COMMAND = "cello:find-command"
/** Main → find bar: how many matches, and which one is selected. */
export const FIND_STATE = "cello:find-state"
/**
 * Main → find bar: a `FindFocus`. Put the cursor in the field and select its text (⌘F again while
 * it's open), in the board's theme.
 */
export const FIND_FOCUS = "cello:find-focus"

export type FindCommand =
  | { readonly kind: "find"; readonly text: string; readonly direction: "next" | "previous" }
  | { readonly kind: "close" }

export interface FindFocus {
  /** ⌘G or ⇧⌘G: also step to the next or previous match. */
  readonly step: "next" | "previous" | null
  /** The board's own theme (its sidebar switch), which can differ from the system's. */
  readonly dark: boolean
}

export interface FindState {
  /** "3 of 12", "No results", or "". */
  readonly label: string
  readonly none: boolean
}

/** What the find bar's preload exposes as `window.celloFind`. */
export interface CelloFindBridge {
  command(command: FindCommand): void
  onState(listener: (state: FindState) => void): void
  onFocus(listener: (focus: FindFocus) => void): void
}
