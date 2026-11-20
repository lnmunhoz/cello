// The find bar's preload (sandboxed, context-isolated): its field and buttons talk to the main process
// through `window.celloFind` (CEL-203).
import { contextBridge, ipcRenderer } from "electron"
import { FIND_COMMAND, FIND_FOCUS, FIND_STATE, type CelloFindBridge, type FindFocus, type FindState } from "../ipc.ts"

const bridge: CelloFindBridge = {
  command: (command) => ipcRenderer.send(FIND_COMMAND, command),
  onState: (listener) => {
    ipcRenderer.on(FIND_STATE, (_event, state: FindState) => listener(state))
  },
  onFocus: (listener) => {
    ipcRenderer.on(FIND_FOCUS, (_event, focus: FindFocus) => listener(focus))
  },
}

contextBridge.exposeInMainWorld("celloFind", bridge)
