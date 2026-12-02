import type { BoardState } from "@cello/client/sync/applyEvents"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { cut, externalError, externalSummary, oneLine, readTools, splitToolName, startSummary } from "./tools.ts"
import { keptInput, parseWriteInput, writeRowSummary } from "./writeTools.ts"

describe("cut: long board text for the model", () => {
  it("cuts by character, never through an emoji's two halves", () => {
    expect(cut("ab", 5)).toBe("ab")
    expect(cut("😀😀😀", 2)).toBe("😀😀…")
    expect(cut("a😀b", 2)).toBe("a😀…")
  })
})

describe("oneLine", () => {
  it("collapses whitespace, trims and cuts", () => {
    expect(oneLine("  a\n\tb   c ", 10)).toBe("a b c")
    expect(oneLine("abc def", 3)).toBe("abc…")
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

  it("writeRowSummary: the one item's line, all done, or how many of how many", () => {
    const done = (key: string) => ({ key, title: "t", link: "l", summary: `Archived ${key}` })
    expect(writeRowSummary("task_archive", { done: [done("CEL-1")], failed: null, notRun: [] })).toBe("Archived CEL-1")
    expect(writeRowSummary("task_archive", { done: [done("CEL-1"), done("CEL-2")], failed: null, notRun: [] })).toBe("Archived 2 tasks")
    expect(writeRowSummary("task_archive", { done: [], failed: { key: "CEL-1", message: "m" }, notRun: [] })).toBe("0 of 1 task done")
    const moved = (key: string, to: string) => ({ key, title: "t", link: "l", summary: `Moved ${key} to ${to}`, movedTo: to })
    expect(writeRowSummary("task_change", { done: [moved("CEL-1", "In Progress"), moved("CEL-2", "In Progress")], failed: null, notRun: [] })).toBe("Moved 2 tasks to In Progress")
    expect(writeRowSummary("task_change", { done: [moved("CEL-1", "Todo"), moved("CEL-2", "Done")], failed: null, notRun: [] })).toBe("Changed 2 tasks")
  })
})

describe("startSummary: the line a tool call shows as it starts", () => {
  it("prints the field as the model sent it, whatever its type, as it did before the input was checked", () => {
    expect(startSummary("task_get", { key: "CEL-1" })).toBe("Reading CEL-1")
    expect(startSummary("task_get", { key: 12 })).toBe("Reading 12")
    expect(startSummary("task_get", {})).toBe("Reading undefined")
  })
})

describe("a call to one of the user's servers (CEL-241)", () => {
  it("splitToolName: Cello's own have no server; another's name is its server and its tool", () => {
    expect(splitToolName("mcp__cello__task_list")).toEqual({ server: null, tool: "task_list" })
    expect(splitToolName("mcp__mcpproxy__call_tool_read")).toEqual({ server: "mcpproxy", tool: "call_tool_read" })
    expect(splitToolName("mcp__my-server__a__b")).toEqual({ server: "my-server", tool: "a__b" })
    expect(splitToolName("Bash")).toEqual({ server: null, tool: "Bash" })
  })

  it("splitToolName: a server named cello_ or a_ never reads as cello or a; loaded names decide first", () => {
    expect(splitToolName("mcp__cello___task_get")).not.toMatchObject({ server: null, tool: "task_get" })
    expect(splitToolName("mcp__a___tool")).not.toMatchObject({ server: "a" })
    expect(splitToolName("mcp__a___tool", ["a"])).toEqual({ server: "a", tool: "_tool" })
    expect(splitToolName("mcp__my-server__a__b", ["my-server"])).toEqual({ server: "my-server", tool: "a__b" })
    expect(splitToolName("mcp__cello__task_get", ["proxy"])).toEqual({ server: null, tool: "task_get" })
  })

  it("externalError: every address is its host only, before the cut, so no key, path or sign-in reaches the thread", () => {
    expect(externalError("Failed: https://user:pw@api.example.com:8443/v1/x?key=sk-9 and\nhttp://b.example/p")).toBe("Failed: api.example.com:8443 and b.example")
    expect(externalError(`${"x".repeat(290)} https://a.example/?key=sk-9`)).not.toContain("sk-9")
    expect(externalError("https://a.example/" + "y".repeat(400))).toBe("a.example")
  })

  it("externalSummary: its input on one line, cut", () => {
    expect(externalSummary({ name: "github:list_issues", args: { repo: "x\ny" } })).toBe(String.raw`{"name":"github:list_issues","args":{"repo":"x\ny"}}`)
    expect(externalSummary({ text: "a".repeat(200) })).toHaveLength(121)
    expect(externalSummary(undefined)).toBe("")
  })
})
