// How a batch of task writes reports back: chat's write tools and the MCP tools (CEL-239) read the same.
import { VersionConflict } from "@cello/contract/errors"
import { describe, expect, it } from "vitest"
import { batchResult, failureText, itemResultText } from "./batch.ts"
import { OutcomeUnknown } from "./TaskActions.ts"

describe("batch results", () => {
  it("failureText says what to do: an unknown outcome reads the task first, a conflict names who", () => {
    expect(failureText("CEL-2", { item: 1, rpc: "move", error: new OutcomeUnknown() }, false, String)).toBe("CEL-2 may or may not have changed. Read it with task_get before trying again.")
    expect(failureText("Dark mode", { item: 0, rpc: "create", error: new OutcomeUnknown() }, false, String)).toBe(
      '"Dark mode" may or may not have been created. Search for it before trying again.',
    )
    const conflict = new VersionConflict({ entity: "task", id: "t", currentVersion: 3, changedBy: "Codex" })
    expect(failureText("CEL-2", { item: 1, rpc: "labels", error: conflict }, true, String)).toBe(
      "CEL-2 was changed by Codex since you read it; read it again. Part of its change went in; read it with task_get.",
    )
  })

  it("batchResult: a stop part-way through an item reports it as partly done, not as never run", () => {
    const link = (key: string) => `cello://task/${key}`
    const done = [{ key: "CEL-1", title: "a", summary: "Changed CEL-1: renamed" }]
    const outcome = { used: ["b:0:update", "b:1:update", "b:1:move"], committed: ["b:0:update", "b:1:update"], failed: null }
    expect(batchResult(["CEL-1", "CEL-2", "CEL-3"], done, outcome, "b", link, String).items).toEqual({
      done: [{ ...done[0], link: "cello://task/CEL-1" }],
      failed: { key: "CEL-2", message: "CEL-2 stopped part-way; read it with task_get." },
      notRun: ["CEL-3"],
    })
    // Stopped between items: the rest never ran, and nothing failed.
    const between = { used: ["b:0:update"], committed: ["b:0:update"], failed: null }
    expect(batchResult(["CEL-1", "CEL-2"], done, between, "b", link, String).items).toMatchObject({ failed: null, notRun: ["CEL-2"] })
  })

  it("itemResultText: a line per item done, then the failure and what never ran", () => {
    expect(itemResultText({ done: [{ key: "CEL-1", title: "a", link: "l", summary: "Changed CEL-1: renamed" }], failed: { key: "CEL-2", message: "CEL-2: No." }, notRun: ["CEL-3"] }))
      .toBe("Changed CEL-1: renamed\nFailed: CEL-2: No.\nNot run: CEL-3")
  })
})
