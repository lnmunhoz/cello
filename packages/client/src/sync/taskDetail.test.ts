import type { Project, Status, Task } from "@cello/contract/entities"
import type { TaskDetail } from "@cello/contract/views"
import { describe, expect, it } from "vitest"
import { taskOfKey } from "./selectors.ts"
import { boardOfTaskDetail } from "./taskDetail.ts"

const project: Project = {
  id: "p9", workspaceId: "w2", name: "Thai Lookup", key: "THAI", color: "#000", description: "", repoPath: null, createdAt: 1, updatedAt: 1, archivedAt: null,
}
const review: Status = { id: "review", workspaceId: "w2", name: "In Review", category: "started", position: "a3", color: "#f2c94c", hidden: false, createdAt: 1, updatedAt: 1, deletedAt: null }
const task: Task = {
  id: "t96", projectId: "p9", number: 96, key: "THAI-96", title: "Show baht prices", description: "", statusId: "review", priority: 2, position: "a0",
  dueDate: null, parentId: null, labelIds: [], createdByActorId: "me", updatedByActorId: null, commentCount: 0, lastCommentAt: null, version: 1, createdAt: 1, updatedAt: 1, archivedAt: null,
}
const detail: TaskDetail = {
  project,
  statuses: [review],
  labels: [],
  milestones: [],
  actors: [],
  task,
  comments: [],
  documents: [],
  history: [],
}

// A task link to a task of another workspace (CEL-142): the board doesn't hold it, so its hover card
// reads `task.get` and shows it with the same pieces as a task the board holds.
describe("boardOfTaskDetail", () => {
  const board = boardOfTaskDetail(detail)

  it("holds the task, findable by its key, with its project and status", () => {
    expect(taskOfKey(board, "THAI-96")).toEqual(task)
    expect(board.projects["p9"]).toEqual(project)
    expect(board.statuses["review"]).toEqual(review)
  })
})
