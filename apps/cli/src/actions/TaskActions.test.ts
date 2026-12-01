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

/** A board whose task.archive takes `archive` to answer, and task.get `get`. */
const actionsWith = (archive: Effect.Effect<unknown, unknown>, get: Effect.Effect<unknown> = Effect.void) =>
  Effect.service(TaskActions).pipe(Effect.provide(TaskActions.layer.pipe(Layer.provide(Layer.succeed(CelloClient)({
    "task.get": ({ key }: { key: string }) => Effect.as(get, { task: { id: key, key } }),
    "task.archive": ({ id }: { id: string }) => Effect.as(archive, { result: { id, key: id }, seq: 1 }),
  } as never)))))

const lost = { _tag: "RpcClientError", reason: { _tag: "SocketCloseError" } }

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

  it.effect("no RPC starts after 90 s: the item it reached never ran, so nothing failed", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.sleep("9 seconds"))
      const fiber = yield* Effect.forkChild(actions.archive(commandIds.fromBase("a"), { keys: keys(12), limits: LIMITS }))
      yield* TestClock.adjust("200 seconds")
      const outcome = yield* Fiber.join(fiber)
      expect(outcome.result).toHaveLength(10)
      expect(outcome.used).toHaveLength(10)
      expect(outcome.failed).toBeNull()
    }))

  it.effect("a connection lost mid-batch stops it with an unknown outcome, keeping what committed", () =>
    Effect.gen(function* () {
      let calls = 0
      const actions = yield* actionsWith(Effect.suspend(() => (++calls === 2 ? Effect.fail(lost) : Effect.void)))
      const outcome = yield* actions.archive(commandIds.fromBase("a"), { keys: keys(3), limits: LIMITS })
      expect(outcome).toMatchObject({ committed: ["a:0:archive"], failed: { item: 1, rpc: "archive", error: { _tag: "OutcomeUnknown" } } })
      expect(outcome.result).toHaveLength(1)
    }))

  it.effect("without limits a lost connection is the call's error, as the CLI explains it", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.fail(lost))
      expect(yield* Effect.flip(actions.archive(commandIds.fresh, { keys: keys(1) }))).toMatchObject({ _tag: "RpcClientError" })
    }))

  it.effect("a read with no answer in 10 s fails BoardTimeout before anything is written", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.die("no archive"), Effect.never)
      const fiber = yield* Effect.forkChild(Effect.flip(actions.prepareChange([{ key: "CEL-1", title: "x" }], LIMITS)))
      yield* TestClock.adjust("10 seconds")
      expect(yield* Fiber.join(fiber)).toMatchObject({ _tag: "BoardTimeout" })
    }))

  it.effect("reads count toward the 90 s: a batch whose reads take it past them writes nothing", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.die("no archive"), Effect.sleep("9 seconds"))
      const fiber = yield* Effect.forkChild(Effect.flip(actions.archive(commandIds.fromBase("a"), { keys: keys(12), limits: LIMITS })))
      yield* TestClock.adjust("200 seconds")
      expect(yield* Fiber.join(fiber)).toMatchObject({ _tag: "BoardTimeout" })
    }))

  it.effect("archive refuses a key that's in the batch twice, in any case, before reading or writing", () =>
    Effect.gen(function* () {
      const actions = yield* actionsWith(Effect.die("no archive"), Effect.die("no read"))
      expect(yield* Effect.flip(actions.archive(commandIds.fresh, { keys: ["CEL-1", "CEL-2", "cel-1"] }))).toMatchObject({
        _tag: "Invalid",
        field: "keys",
        reason: "CEL-1 is in the batch twice",
      })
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
