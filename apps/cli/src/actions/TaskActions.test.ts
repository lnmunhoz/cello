// CEL-153: TaskActions' limits for chat, against a board that answers slowly or never (a fake client, on the
// test clock). The real board's behaviour is in test/integration/taskActions.test.ts.
import { CelloClient } from "@cello/client/client"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as TestClock from "effect/testing/TestClock"
import { commandIds, type Limits, TaskActions } from "./TaskActions.ts"

const LIMITS: Limits = { rpc: "10 seconds", total: "90 seconds" }

/** A board whose task.archive takes `archive` to answer. */
const actionsWith = (archive: Effect.Effect<unknown>) =>
  Effect.service(TaskActions).pipe(Effect.provide(TaskActions.layer.pipe(Layer.provide(Layer.succeed(CelloClient)({
    "task.get": ({ key }: { key: string }) => Effect.succeed({ task: { id: key, key } }),
    "task.archive": ({ id }: { id: string }) => Effect.as(archive, { result: { id, key: id }, seq: 1 }),
  } as never)))))

const keys = (n: number) => Array.from({ length: n }, (_, i) => `CEL-${i + 1}`)

describe("TaskActions limits", () => {
  it.effect("an RPC with no answer in 10 s stops the batch with an unknown outcome, and nothing after it runs", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.never)
      const fiber = yield* Effect.forkChild(actions.archive(commandIds.fromBase("a"), { keys: keys(2), limits: LIMITS }))
      yield* TestClock.adjust("10 seconds")
      const outcome = yield* Fiber.join(fiber)
      expect(outcome).toMatchObject({ result: [], used: ["a:0:archive"], committed: [], failed: { item: 0, rpc: "archive", error: { _tag: "OutcomeUnknown" } } })
    }))

  it.effect("no RPC starts after 90 s: the item it reached has an unknown outcome", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.sleep("9 seconds"))
      const fiber = yield* Effect.forkChild(actions.archive(commandIds.fromBase("a"), { keys: keys(12), limits: LIMITS }))
      yield* TestClock.adjust("200 seconds")
      const outcome = yield* Fiber.join(fiber)
      expect(outcome.result).toHaveLength(10)
      expect(outcome.used).toHaveLength(10)
      expect(outcome.failed).toMatchObject({ item: 10, error: { _tag: "OutcomeUnknown" } })
    }))

  it.effect("a stop lets the RPC running finish, then starts no other; nothing failed", () =>
    Effect.gen(function* () {
      const stop = new AbortController()
      const actions = yield* actionsWith(Effect.sync(() => stop.abort()))
      const outcome = yield* actions.archive(commandIds.fromBase("a"), { keys: keys(3), limits: { ...LIMITS, signal: stop.signal } })
      expect(outcome).toMatchObject({ used: ["a:0:archive"], committed: ["a:0:archive"], failed: null })
      expect(outcome.result).toHaveLength(1)
    }))

  it.effect("without limits (the CLI) an RPC may take as long as it takes", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.sleep("5 minutes"))
      const fiber = yield* Effect.forkChild(actions.archive(commandIds.fresh, { keys: keys(1) }))
      yield* TestClock.adjust("5 minutes")
      expect((yield* Fiber.join(fiber)).failed).toBeNull()
    }))
})
