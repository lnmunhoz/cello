// The find bar (CEL-203): its own small WebContentsView floating over the view it searches (the board,
// or the panel's page), so its field is never one of the page's matches. It runs Electron's findInPage
// on that view and shows the count; closing it clears the highlights and gives the page its focus back.
import { WebContentsView, type WebContents } from "electron"
import { FIND_COMMAND, FIND_FOCUS, FIND_STATE, type FindCommand, type FindFocus, type FindState } from "../ipc.ts"
import type { Rect } from "../window/layout.ts"
import { FIND_BAR_RADIUS, findBarBackground, findBarBounds, findOptions, matchLabel, type FindDirection } from "./find.ts"

export interface FindBarFiles {
  readonly findPreload: string
  readonly findHtml: string
}

export interface FindTarget {
  readonly contents: WebContents
  /** Where the searched view sits in the window now. */
  readonly bounds: () => Rect
}

/** Longer than anyone types into a find field. */
const MAX_TEXT = 1000

const isCommand = (value: unknown): value is FindCommand => {
  if (typeof value !== "object" || value === null) return false
  const { kind, text, direction } = value as { kind?: unknown; text?: unknown; direction?: unknown }
  if (kind === "close") return true
  return kind === "find" && typeof text === "string" && text.length <= MAX_TEXT && (direction === "next" || direction === "previous")
}

export class FindBar {
  readonly view: WebContentsView
  #target: FindTarget | null = null
  /** The text of the search running on the target, so a repeat steps instead of starting over. */
  #searched: string | null = null
  #unwire: (() => void) | null = null

  constructor(files: FindBarFiles) {
    this.view = new WebContentsView({
      webPreferences: { preload: files.findPreload, contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    // A view can't show through its corners, so the view itself is rounded and painted the bar's
    // colour (on each open, in the board's theme): no dark squares at the corners.
    this.view.setBorderRadius(FIND_BAR_RADIUS)
    this.view.setBackgroundColor(findBarBackground(false))
    this.view.setVisible(false)
    const contents = this.view.webContents
    contents.ipc.on(FIND_COMMAND, (_event, command: unknown) => {
      if (!isCommand(command)) return
      if (command.kind === "close") this.close()
      else this.#find(command.text, command.direction)
    })
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("will-navigate", (event) => event.preventDefault())
    void contents.loadFile(files.findHtml)
  }

  get isOpen(): boolean {
    return this.#target !== null
  }

  /** The view being searched, while the bar is open. */
  get target(): WebContents | null {
    return this.#target?.contents ?? null
  }

  /**
   * ⌘F: opens the bar over `target`, or moves it there from another view, and puts the cursor in it.
   * `step` (⌘G, ⇧⌘G) also moves to the next or previous match of what's typed. `dark`: the board's theme.
   */
  open(target: FindTarget, step: FindDirection | null, dark: boolean): void {
    if (this.#target?.contents !== target.contents) {
      this.#clear()
      this.#target = target
      this.#searched = null
      this.#wire(target.contents)
    }
    this.view.setBackgroundColor(findBarBackground(dark))
    this.relayout()
    this.view.setVisible(true)
    this.view.webContents.focus()
    this.view.webContents.send(FIND_FOCUS, { step, dark } satisfies FindFocus)
  }

  /** Closes the bar: the highlights go, the selected match stays selected, and the page gets the focus back. */
  close(): void {
    const target = this.#target
    if (!target) return
    this.#clear()
    this.#target = null
    this.view.setVisible(false)
    if (!target.contents.isDestroyed()) target.contents.focus()
  }

  /** Follows the searched view when the window or the panel changes size. */
  relayout(): void {
    if (this.#target) this.view.setBounds(findBarBounds(this.#target.bounds()))
  }

  destroy(): void {
    this.#clear()
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close()
  }

  #find(text: string, direction: FindDirection): void {
    const contents = this.#target?.contents
    if (!contents || contents.isDestroyed()) return
    if (text === "") {
      contents.stopFindInPage("clearSelection")
      this.#searched = null
      this.#send({ label: "", none: false })
      return
    }
    const options = findOptions({ text, previous: this.#searched, direction })
    this.#searched = text
    contents.findInPage(text, options)
  }

  #wire(contents: WebContents): void {
    const found = (_event: Electron.Event, result: Electron.Result) => {
      // An early report can say 0 before the count is in: only the final one may say "No results".
      if (!result.finalUpdate && result.matches === 0) return
      this.#send({ label: matchLabel({ active: result.activeMatchOrdinal, matches: result.matches }), none: result.matches === 0 })
    }
    // A new page has none of the old matches: the next Enter searches it afresh. Only a full navigation:
    // the board changes route in-page all the time and its highlights stay, so the count does too.
    const navigated = () => {
      this.#searched = null
      this.#send({ label: "", none: false })
    }
    contents.on("found-in-page", found)
    contents.on("did-navigate", navigated)
    this.#unwire = () => {
      contents.off("found-in-page", found)
      contents.off("did-navigate", navigated)
    }
  }

  #clear(): void {
    const contents = this.#target?.contents
    this.#unwire?.()
    this.#unwire = null
    if (contents && !contents.isDestroyed()) contents.stopFindInPage("keepSelection")
    this.#searched = null
    this.#send({ label: "", none: false })
  }

  #send(state: FindState): void {
    if (!this.view.webContents.isDestroyed()) this.view.webContents.send(FIND_STATE, state)
  }
}
