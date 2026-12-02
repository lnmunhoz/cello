import type { BoardState } from "@cello/client/sync/applyEvents"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { VersionConflict } from "@cello/contract/errors"
import { OutcomeUnknown } from "../actions/TaskActions.ts"
import { cut, readTools, startSummary } from "./tools.ts"
import { batchResult, failureText, keptInput, parseWriteInput, writeRowSummary } from "./writeTools.ts"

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

describe("write tools' pure parts", () => {
  it("parseWriteInput refuses an item that changes nothing, in a sentence that names it", () => {
    expect(parseWriteInput("task_change", { items: [{ key: "CEL-1" }] })).toEqual({ problem: expect.stringContaining("items.0: Each item changes something besides its key.") })
    expect(parseWriteInput("task_archive", { keys: ["CEL-1"], extra: 1 })).toEqual({ input: { keys: ["CEL-1"] } })
  })

  it("keptInput keeps the checked rows of a batch; a comment is one row", () => {
    const input = { items: [{ key: "CEL-1", column: "Todo" }, { key: "CEL-2", column: "Todo" }, { key: "CEL-3", column: "Todo" }] }
    expect(keptInput("task_change", input, [0, 2]).items.map((i) => i.key)).toEqual(["CEL-1", "CEL-3"])
    expect(keptInput("task_archive", { keys: ["A-1", "A-2"] }, [1])).toEqual({ keys: ["A-2"] })
    expect(keptInput("task_comment", { key: "A-1", body: "x" }, [0])).toEqual({ key: "A-1", body: "x" })
  })

  it("failureText says what to do: an unknown outcome reads the task first, a conflict names who", () => {
    expect(failureText("CEL-2", { item: 1, rpc: "move", error: new OutcomeUnknown() }, false)).toBe("CEL-2 may or may not have changed. Read it with task_get before trying again.")
    expect(failureText("Dark mode", { item: 0, rpc: "create", error: new OutcomeUnknown() }, false)).toBe(
      '"Dark mode" may or may not have been created. Search for it before trying again.',
    )
    const conflict = new VersionConflict({ entity: "task", id: "t", currentVersion: 3, changedBy: "Codex" })
    expect(failureText("CEL-2", { item: 1, rpc: "labels", error: conflict }, true)).toBe(
      "CEL-2 was changed by Codex since you read it; read it again. Part of its change went in; read it with task_get.",
    )
  })

  it("writeRowSummary: the one item's line, all done, or how many of how many", () => {
    const done = (key: string) => ({ key, title: "t", link: "l", summary: `Archived ${key}` })
    expect(writeRowSummary("task_archive", { done: [done("CEL-1")], failed: null, notRun: [] })).toBe("Archived CEL-1")
    expect(writeRowSummary("task_archive", { done: [done("CEL-1"), done("CEL-2")], failed: null, notRun: [] })).toBe("Archived 2 tasks")
    expect(writeRowSummary("task_archive", { done: [], failed: { key: "CEL-1", message: "m" }, notRun: [] })).toBe("0 of 1 task done")
    const moved = (key: string, to: string) => ({ key, title: "t", link: "l", summary: `Moved ${key} to ${to}`, movedTo: to })
    expect(writeRowSummary("task_change", { done: [moved("CEL-1", "In Progress"), moved("CEL-2", "In Progress")], failed: null, notRun: [] })).toBe("Moved 2 tasks to In Progress")
    expect(writeRowSummary("task_change", { done: [moved("CEL-1", "Todo"), moved("CEL-2", "Done")], failed: null, notRun: [] })).toBe("Changed 2 tasks")
  })

  it("batchResult: a stop part-way through an item reports it as partly done, not as never run", () => {
    const link = (key: string) => `cello://task/${key}`
    const done = [{ key: "CEL-1", title: "a", summary: "Changed CEL-1: renamed" }]
    const outcome = { used: ["b:0:update", "b:1:update", "b:1:move"], committed: ["b:0:update", "b:1:update"], failed: null }
    expect(batchResult(["CEL-1", "CEL-2", "CEL-3"], done, outcome, "b", link).items).toEqual({
      done: [{ ...done[0], link: "cello://task/CEL-1" }],
      failed: { key: "CEL-2", message: "CEL-2 stopped part-way; read it with task_get." },
      notRun: ["CEL-3"],
    })
    // Stopped between items: the rest never ran, and nothing failed.
    const between = { used: ["b:0:update"], committed: ["b:0:update"], failed: null }
    expect(batchResult(["CEL-1", "CEL-2"], done, between, "b", link).items).toMatchObject({ failed: null, notRun: ["CEL-2"] })
  })
})

describe("startSummary: the line a tool call shows as it starts", () => {
  it("prints the field as the model sent it, whatever its type, as it did before the input was checked", () => {
    expect(startSummary("task_get", { key: "CEL-1" })).toBe("Reading CEL-1")
    expect(startSummary("task_get", { key: 12 })).toBe("Reading 12")
    expect(startSummary("task_get", {})).toBe("Reading undefined")
  })
})
