// The board's preload (sandboxed, context-isolated): exposes `window.celloDesktop` so the web app
// can open pages in the side panel. The main process accepts only http(s) URLs from it.
import { contextBridge, ipcRenderer } from "electron"
import { CHAT_FEATURES, eventFor, stateFor } from "@cello/domain/chatFeatures"
import type { DesktopBoardState } from "@cello/domain/desktopBoard"
import type { UpdateState } from "@cello/release/updates"
import type { CelloDesktop, DesktopAppNotice, DesktopChatEvent, DesktopChatSnapshot, OpenMessage } from "../../web/src/lib/desktop.ts"
import type { OpenTaskMessage } from "../../web/src/viewer/viewer.ts"
import {
  APP_NOTICE,
  APP_RESTART,
  BOARD_COMMAND,
  BOARD_OPEN,
  BOARD_OPEN_TASK,
  BOARD_STATE,
  CHAT_ATTACH,
  CHAT_COMMAND,
  CHAT_EVENT,
  CHAT_SNAPSHOT,
  PANEL_CLOSE,
  PANEL_OPEN,
  UPDATE_COMMAND,
  UPDATE_STATE,
} from "./ipc.ts"
import { mouseButtonDirection } from "./window/history.ts"

// The app's restart notice (CEL-75). Main sends it after each board load, maybe before the web app
// listens, so the last one is kept and handed to each new listener.
let notice: DesktopAppNotice | null = null
const noticeListeners: Array<(notice: DesktopAppNotice | null) => void> = []
ipcRenderer.on(APP_NOTICE, (_event, next: DesktopAppNotice | null) => {
  notice = next
  for (const listener of noticeListeners) listener(notice)
})

// The update state (CEL-140), kept and handed to each new listener the same way.
let updateState: UpdateState | null = null
const updateListeners: Array<(state: UpdateState) => void> = []
ipcRenderer.on(UPDATE_STATE, (_event, next: UpdateState) => {
  updateState = next
  for (const listener of updateListeners) listener(next)
})

// Settings → Board (CEL-149), kept and handed to each new listener the same way.
let boardState: DesktopBoardState | null = null
const boardListeners: Array<(state: DesktopBoardState) => void> = []
ipcRenderer.on(BOARD_STATE, (_event, next: DesktopBoardState) => {
  boardState = next
  for (const listener of boardListeners) listener(next)
})

// Cello chat (CEL-153): events go to the listeners there are now, each only those it knows (CEL-241), with an approval
// mode it knows (CEL-257); a page catches up with `snapshot`.
const chatListeners: Array<{ readonly listener: (entry: DesktopChatEvent) => void; readonly features: unknown }> = []
ipcRenderer.on(CHAT_EVENT, (_event, next: DesktopChatEvent) => {
  for (const { listener, features } of chatListeners) {
    const event = eventFor(next.event, features)
    if (event) listener({ seq: next.seq, event })
  }
})

/** Sends a command to main as plain data. */
const sendPlain = (channel: string, command: unknown) =>
  // oxlint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is the filter: it drops functions, undefined and prototypes, where structuredClone throws on a function
  ipcRenderer.send(channel, JSON.parse(JSON.stringify(command ?? null)))

const bridge: CelloDesktop = {
  isDesktop: true,
  openPanel: (url, title) => {
    if (typeof url !== "string") return
    ipcRenderer.send(PANEL_OPEN, { url, ...(typeof title === "string" ? { title } : {}) })
  },
  closePanel: () => ipcRenderer.send(PANEL_CLOSE),
  onAppNotice: (listener) => {
    if (typeof listener !== "function") return () => {}
    noticeListeners.push(listener)
    listener(notice)
    return () => {
      const index = noticeListeners.indexOf(listener)
      if (index >= 0) noticeListeners.splice(index, 1)
    }
  },
  restartApp: () => ipcRenderer.send(APP_RESTART),
  updates: {
    onState: (listener) => {
      if (typeof listener !== "function") return () => {}
      updateListeners.push(listener)
      if (updateState) listener(updateState)
      return () => {
        const index = updateListeners.indexOf(listener)
        if (index >= 0) updateListeners.splice(index, 1)
      }
    },
    // Main checks every field (parseUpdateCommand); only plain data crosses.
    command: (command) => sendPlain(UPDATE_COMMAND, command),
  },
  board: {
    onState: (listener) => {
      if (typeof listener !== "function") return () => {}
      boardListeners.push(listener)
      if (boardState) listener(boardState)
      return () => {
        const index = boardListeners.indexOf(listener)
        if (index >= 0) boardListeners.splice(index, 1)
      }
    },
    // Main checks every field (parseDesktopBoardCommand, then the folder and port); only plain data crosses.
    command: (command) => sendPlain(BOARD_COMMAND, command),
  },
  chat: {
    features: CHAT_FEATURES,
    onEvent: (listener, features) => {
      if (typeof listener !== "function") return () => {}
      const entry = { listener, features }
      chatListeners.push(entry)
      return () => {
        const index = chatListeners.indexOf(entry)
        if (index >= 0) chatListeners.splice(index, 1)
      }
    },
    snapshot: (features) =>
      ipcRenderer.invoke(CHAT_SNAPSHOT).then((snapshot: DesktopChatSnapshot | null) => snapshot && { seq: snapshot.seq, state: stateFor(snapshot.state, features) }),
    // Bytes don't survive sendPlain's JSON, so only these fields go, each checked here and again by main (parseChatAttach).
    attach: (file) => {
      const bytes = (value: unknown) => (Object.prototype.toString.call(value) === "[object Uint8Array]" ? value : undefined)
      if (typeof file?.name !== "string" || typeof file.type !== "string" || bytes(file.bytes) === undefined) return Promise.resolve(null)
      const view = bytes(file.view)
      return ipcRenderer.invoke(CHAT_ATTACH, { name: file.name, type: file.type, bytes: file.bytes, ...(view ? { view } : {}) })
    },
    // Main checks every field (parseChatCommand); only plain data crosses.
    command: (command) => sendPlain(CHAT_COMMAND, command),
  },
}

contextBridge.exposeInMainWorld("celloDesktop", bridge)

// A mouse's back and forward buttons go back and forward in the board. macOS reports them only to the
// page; on Windows and Linux they arrive as app commands, which MainWindow takes, so
// `mouseButtonDirection` is null there and the board moves once.
window.addEventListener("mouseup", (event) => {
  const direction = mouseButtonDirection(event.button, process.platform)
  if (direction === null) return
  event.preventDefault()
  if (direction === "back") history.back()
  else history.forward()
})

// A task key clicked in the panel: the web app opens it as it does one clicked in its own viewer's
// iframe, from a same-origin `cello:task` message (the web app checks the key).
ipcRenderer.on(BOARD_OPEN_TASK, (_event, key: unknown) => {
  if (typeof key === "string") window.postMessage({ type: "cello:task", key } satisfies OpenTaskMessage, window.location.origin)
})

// A page on the board (a `cello://open` link, a ⌘-click): the web app opens it in its side panel, as it
// does a link a page framed in its viewer asks it to open (CEL-60).
ipcRenderer.on(BOARD_OPEN, (_event, url: unknown) => {
  if (typeof url === "string") window.postMessage({ type: "cello:open", item: { url } } satisfies OpenMessage, window.location.origin)
})
