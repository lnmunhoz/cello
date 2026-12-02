// A project page's columns (CEL-153): the board, the chat on the side you chose, and an open task's panel, which
// stays on the far right. Grid columns, 1-based; `chat` is 0 when the chat isn't shown.
import type { ChatSide } from "../chat/panelState.ts"

const BOARD = "minmax(0,1fr)"
const CHAT = "var(--chat-panel-width)"
const TASK = "var(--task-panel-width)"

export interface ProjectColumns {
  /** The grid's columns below 768 px, where an open task takes the board's place. */
  readonly narrow: string
  /** The grid's columns from 768 px. */
  readonly wide: string
  readonly board: number
  readonly chat: number
  /** Where an open task goes in a wide window: its own column when docked, else the board's. */
  readonly task: number
}

export const projectColumns = ({ chat, taskDocked }: { readonly chat: ChatSide | null; readonly taskDocked: boolean }): ProjectColumns => {
  const main = chat === null ? [BOARD] : chat === "left" ? [CHAT, BOARD] : [BOARD, CHAT]
  const board = main.indexOf(BOARD) + 1
  return {
    narrow: main.join(" "),
    wide: (taskDocked ? [...main, TASK] : main).join(" "),
    board,
    chat: chat === null ? 0 : main.indexOf(CHAT) + 1,
    task: taskDocked ? main.length + 1 : board,
  }
}
