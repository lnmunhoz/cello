// A project page's columns (CEL-153): the board, the chat on the side you chose, and an open task's panel right of
// the board, so the chat keeps the edge it was put on: board, task, chat when the chat is on the right. Grid columns, 1-based; `chat` is 0 when the chat isn't shown.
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
  /** The chat's column below 768 px, and from 768 px (after a docked task's when the chat is on the right); 0 when hidden. */
  readonly chat: number
  readonly chatWide: number
  /** Where an open task goes in a wide window: its own column when docked, else the board's. */
  readonly task: number
}

export const projectColumns = ({ chat, taskDocked }: { readonly chat: ChatSide | null; readonly taskDocked: boolean }): ProjectColumns => {
  const main = chat === null ? [BOARD] : chat === "left" ? [CHAT, BOARD] : [BOARD, CHAT]
  const board = main.indexOf(BOARD) + 1
  const wide = taskDocked ? main.toSpliced(board, 0, TASK) : main
  return {
    narrow: main.join(" "),
    wide: wide.join(" "),
    board,
    chat: chat === null ? 0 : main.indexOf(CHAT) + 1,
    chatWide: chat === null ? 0 : wide.indexOf(CHAT) + 1,
    task: taskDocked ? board + 1 : board,
  }
}
