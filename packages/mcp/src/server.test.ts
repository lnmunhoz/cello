// CEL-239: what the MCP server does around every tool, on a fake board: input checks and failures as error results.
import { CelloClient } from "@cello/client/client"
import { TaskActions } from "@cello/client/TaskActions"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import { McpBoard } from "./McpBoard.ts"
import { McpCallers, oneCaller, registrations } from "./server.ts"

/** A board whose RPCs are `rpcs`; anything else dies. */
const boardOn = (rpcs: Record<string, (payload: any) => Effect.Effect<unknown, unknown>> = {}) => {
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
  return Layer.mergeAll(board, TaskActions.layer).pipe(Layer.provideMerge(client))
}

const LABELS = { "label.list": () => Effect.succeed({ project: { id: "p", key: "CEL" }, labels: [] }) }

/** An MCP client on a board whose RPCs are `rpcs`, all of its calls as one caller. */
const clientOn = (rpcs: Record<string, (payload: any) => Effect.Effect<unknown, unknown>> = {}) =>
  Effect.map(
    McpTest.makeClient(registrations, { protocols: [McpProtocol.v2025_11_25] }).pipe(Effect.provide(oneCaller.pipe(Layer.provide(boardOn(rpcs))))),
    (mcp) => (name: string, args: Record<string, unknown>) =>
      Effect.map(mcp.callTool({ name, arguments: args }), (r) => ({ isError: r.isError === true, text: r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n") })),
  )

describe("the caller", () => {
  it.effect("is looked up on every call, by the name the client gave at initialize", () =>
    Effect.gen(function* () {
      const asked: Array<string | undefined> = []
      const callers = Layer.effect(McpCallers)(Effect.map(Layer.build(boardOn(LABELS)), (services) => ({
        servicesFor: (clientName: string | undefined) => Effect.sync(() => (asked.push(clientName), services)),
      })))
      for (const name of ["agent-a", "agent-b"]) {
        const mcp = yield* McpTest.makeClient(registrations, { protocols: [McpProtocol.v2025_11_25], clientInfo: { name, version: "1" } }).pipe(Effect.provide(callers))
        yield* mcp.callTool({ name: "label_list", arguments: { project: "CEL" } })
      }
      expect(asked).toEqual(["agent-a", "agent-b"])
    }).pipe(Effect.scoped))
})

describe("a defect in a tool", () => {
  it.effect("becomes that call's error result, and the server goes on answering", () =>
    Effect.gen(function* () {
      const call = yield* clientOn(LABELS)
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
