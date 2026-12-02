// CEL-239: what the MCP server does around every tool, on a fake board: input checks and failures as error results.
import { CelloClient } from "@cello/client/client"
import { TaskActions } from "@cello/client/TaskActions"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import { McpBoard } from "./McpBoard.ts"
import { registrations } from "./server.ts"

/** An MCP client on a board whose RPCs are `rpcs`; anything else dies. */
const clientOn = (rpcs: Record<string, (payload: any) => Effect.Effect<unknown, unknown>> = {}) => {
  const client = Layer.succeed(CelloClient)(new Proxy(rpcs, { get: (target, rpc: string) => target[rpc] ?? (() => Effect.die(`no ${rpc}`)) }) as never)
  const board = Layer.succeed(McpBoard)({
    httpUrl: "http://127.0.0.1:4747",
    flavor: "release",
    project: { key: "CEL" },
    version: "1.0.0",
    source: null,
    explain: (error) => `explained ${JSON.stringify(error)}`,
    upload: () => Effect.die("no upload"),
  })
  return Effect.map(
    McpTest.makeClient(registrations, { protocols: [McpProtocol.v2025_11_25] }).pipe(
      Effect.provide(Layer.mergeAll(board, TaskActions.layer).pipe(Layer.provideMerge(client))),
    ),
    (mcp) => (name: string, args: Record<string, unknown>) =>
      Effect.map(mcp.callTool({ name, arguments: args }), (r) => ({ isError: r.isError === true, text: r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n") })),
  )
}

describe("a defect in a tool", () => {
  it.effect("becomes that call's error result, and the server goes on answering", () =>
    Effect.gen(function* () {
      const call = yield* clientOn({ "label.list": () => Effect.succeed({ project: { id: "p", key: "CEL" }, labels: [] }) })
      // context isn't on this board: the call dies.
      expect(yield* call("cello_context", {})).toEqual({ isError: true, text: expect.stringContaining("no context") })
      expect(yield* call("label_list", {})).toMatchObject({ isError: false })
    }).pipe(Effect.scoped))
})

describe("input", () => {
  it.effect("a field the tool doesn't have is refused by name, with the tool's word for a CLI flag", () =>
    Effect.gen(function* () {
      const call = yield* clientOn()
      expect(yield* call("task_update", { items: [{ key: "CEL-1", status: "Done" }] })).toEqual({
        isError: true,
        text: `task_update's input doesn't fit: items[0] has no field "status"; use column, this tool's name for --status.`,
      })
      expect(yield* call("task_get", { key: "CEL-1", verbose: true })).toEqual({
        isError: true,
        text: `task_get's input doesn't fit: there's no field "verbose".`,
      })
      expect((yield* call("task_create", { items: [{ title: "A", priority: "asap" }] })).text).toBe(
        `task_create's input doesn't fit: items[0].priority: Expected "urgent" | "high" | "medium" | "low" | "none".`,
      )
    }).pipe(Effect.scoped))
})
