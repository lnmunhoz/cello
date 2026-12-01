import { describe, expect, it } from "vitest"
import { projectColumns } from "./columns.ts"

describe("projectColumns", () => {
  it("is the board alone, and the task panel's column beside it in a wide window", () => {
    expect(projectColumns({ chat: null, taskDocked: false })).toEqual({ narrow: "minmax(0,1fr)", wide: "minmax(0,1fr)", board: 1, chat: 0, task: 1 })
    expect(projectColumns({ chat: null, taskDocked: true })).toEqual({
      narrow: "minmax(0,1fr)",
      wide: "minmax(0,1fr) var(--task-panel-width)",
      board: 1,
      chat: 0,
      task: 2,
    })
  })

  it("puts the chat left of the board, or between the board and the task panel; the task panel stays on the far right", () => {
    expect(projectColumns({ chat: "left", taskDocked: true })).toEqual({
      narrow: "var(--chat-panel-width) minmax(0,1fr)",
      wide: "var(--chat-panel-width) minmax(0,1fr) var(--task-panel-width)",
      board: 2,
      chat: 1,
      task: 3,
    })
    expect(projectColumns({ chat: "right", taskDocked: true })).toEqual({
      narrow: "minmax(0,1fr) var(--chat-panel-width)",
      wide: "minmax(0,1fr) var(--chat-panel-width) var(--task-panel-width)",
      board: 1,
      chat: 2,
      task: 3,
    })
    // A task shown as a page, or in a narrow window, takes the board's place.
    expect(projectColumns({ chat: "left", taskDocked: false })).toMatchObject({ wide: "var(--chat-panel-width) minmax(0,1fr)", board: 2, task: 2 })
  })
})
