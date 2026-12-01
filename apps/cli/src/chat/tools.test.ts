import type { BoardState } from "@cello/client/sync/applyEvents"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { cut, readTools } from "./tools.ts"

describe("cut: long board text for the model", () => {
  it("cuts by character, never through an emoji's two halves", () => {
    expect(cut("ab", 5)).toBe("ab")
    expect(cut("😀😀😀", 2)).toBe("😀😀…")
    expect(cut("a😀b", 2)).toBe("a😀…")
  })
})

describe("readTools: all projects scope", () => {
  it("names available projects and asks to pass one when project is omitted on all projects", async () => {
    const board: BoardState = {
      seq: 1,
      actors: {},
      workspaces: { w1: { id: "w1", name: "Lucas", position: "a0", createdAt: 1, updatedAt: 1, archivedAt: null } as never },
      projects: {
        p1: { id: "p1", workspaceId: "w1", name: "Cello", key: "CEL", color: "#999", description: "", repoPath: null, createdAt: 1, updatedAt: 1, archivedAt: null },
        p2: { id: "p2", workspaceId: "w1", name: "ThaiLookup", key: "THAI", color: "#999", description: "", repoPath: null, createdAt: 1, updatedAt: 1, archivedAt: null },
      },
      statuses: {},
      labels: {},
      milestones: {},
      tasks: {},
      documents: {},
    }
    const summaries: string[] = []
    const tools = readTools({
      run: (effect) => Effect.runPromise(effect as Effect.Effect<never, never, never>),
      board: () => board,
      scope: () => ({ workspaceId: "w1", projectKey: null, taskKey: null }),
      flavor: "release",
      finished: (_id, summary) => summaries.push(summary),
    })
    const taskList = tools.find((t) => t.name === "task_list")!
    const result = await taskList.handler({}, {})
    expect(result.isError).toBe(true)
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain("No current project (all projects)")
    expect(text).toContain("pass one with project")
    expect(text).toContain("CEL, THAI")
    expect(summaries).toEqual([text])
  })
})
