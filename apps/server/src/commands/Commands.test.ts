import { describe, expect, it } from "@effect/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as SqlClient from "effect/sql/SqlClient"
import * as TaskService from "../task/TaskService.ts"
import { cmd, setupProject } from "../testing/fixtures.ts"
import { asHuman, services } from "../testing/TestLayers.ts"
import * as Commands from "./Commands.ts"

const run = <A, E>(effect: Effect.Effect<A, E, any>) => asHuman(effect).pipe(Effect.provide(services())) as Effect.Effect<A, E>

const receipts = (commandId: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    sql<{ result: string }>`SELECT result FROM command_receipts WHERE command_id = ${commandId}`)

describe("Commands", () => {
  // Shutting down interrupts the requests in flight (CEL-17). A write that has started commits.
  it.effect("a write that has started still commits when its request is interrupted", () =>
    run(Effect.gen(function* () {
      const commands = yield* Commands.Commands
      const entered = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      const commandId = cmd()
      const write = yield* Effect.forkChild(
        commands.write({ commandId, rpc: "test.write" }, () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(gate)), Effect.as("written"))),
      )
      yield* Deferred.await(entered)
      // Interrupted mid-transaction, as a closing connection or a stopping server does.
      write.interruptUnsafe()
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.await(write)
      expect(yield* receipts(commandId)).toEqual([{ result: JSON.stringify("written") }])
    })))

  it.effect("a write still waiting for its turn is cancelled by an interrupt and writes nothing", () =>
    run(Effect.gen(function* () {
      const commands = yield* Commands.Commands
      const entered = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      const first = yield* Effect.forkChild(
        commands.write({ commandId: cmd(), rpc: "test.write" }, () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(gate)), Effect.as("first"))),
      )
      yield* Deferred.await(entered)
      const queuedId = cmd()
      const calling = yield* Deferred.make<void>()
      let ran = false
      const queued = yield* Effect.forkChild(Deferred.succeed(calling, undefined).pipe(
        Effect.andThen(commands.write({ commandId: queuedId, rpc: "test.write" }, () => Effect.sync(() => (ran = true)))),
      ))
      // `calling` wakes this fiber only once the queued one has suspended, and the only place it can
      // suspend before its change runs is the wait for the first write's permit.
      yield* Deferred.await(calling)
      expect(ran).toBe(false)
      yield* Fiber.interrupt(queued)
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(first)
      expect(Exit.hasInterrupts(yield* Fiber.await(queued))).toBe(true)
      expect(ran).toBe(false)
      expect(yield* receipts(queuedId)).toEqual([])
    })))

  // The server's own bookkeeping (a session checking in) has no client retrying it: no receipt to keep.
  it.effect("a write without a receipt still commits and returns its seq, and keeps no receipt", () =>
    run(Effect.gen(function* () {
      const commands = yield* Commands.Commands
      const commandId = cmd()
      const written = yield* commands.write({ commandId, rpc: "test.write", receipt: false }, () => Effect.succeed("done"))
      expect(written).toEqual({ result: "done", seq: null })
      expect(yield* receipts(commandId)).toEqual([])
    })))

  // CEL-153: a receipt only answers a retry of the same RPC. Another RPC under that id would get the
  // first one's result back and write nothing, without a word.
  it.effect("a command id already used by another RPC is refused with Invalid, and nothing runs", () =>
    run(Effect.gen(function* () {
      const commands = yield* Commands.Commands
      const commandId = cmd()
      yield* commands.write({ commandId, rpc: "task.update" }, () => Effect.succeed("updated"))
      let ran = false
      const refused = yield* Effect.flip(commands.write({ commandId, rpc: "task.setMilestone" }, () => Effect.sync(() => (ran = true))))
      expect(refused).toMatchObject({ _tag: "Invalid", field: "commandId" })
      expect(ran).toBe(false)
      // A retry of the same RPC still gets its receipt.
      expect(yield* commands.write({ commandId, rpc: "task.update" }, () => Effect.succeed("again"))).toEqual({ result: "updated", seq: null })
    })))

  // CEL-215: links follow every write, in its transaction. SQL triggers queue a changed row; the write derives
  // its links before it commits, so a change that fails takes its links with it.
  describe("links follow the write", () => {
    const links = Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
      Effect.gen(function* () {
        const rows = yield* sql<{ kind: string; from_type: string }>`SELECT kind, from_type FROM links ORDER BY kind, from_type, from_id`
        const pending = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM links_pending`
        return { rows, pending: pending[0]!.n }
      }))

    const board = Effect.gen(function* () {
      const { project, status } = yield* setupProject
      const tasks = yield* TaskService.TaskService
      const { result: first } = yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "One", statusId: status["Todo"]!.id })
      yield* tasks.create({ commandId: cmd(), projectId: project.id, title: "Two", statusId: status["Todo"]!.id })
      return first
    })

    it.effect("a write that adds a row the links read ends with its links built and the queue empty, whichever code wrote the row", () =>
      run(Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const commands = yield* Commands.Commands
        const first = yield* board
        expect(yield* links).toEqual({ rows: [], pending: 0 })
        // A change that inserts a comment with plain SQL, the way no service is asked to remember links.
        yield* commands.write({ commandId: cmd(), rpc: "test.write" }, ({ now, caller }) =>
          sql`INSERT INTO comments (id, task_id, body, actor_id, created_at, updated_at)
            VALUES ('c1', ${first.id}, 'Blocked by CEL-2', ${caller.actorId}, ${now}, ${now})`)
        expect(yield* links).toEqual({ rows: [{ kind: "mention", from_type: "comment" }], pending: 0 })
      })))

    it.effect("a write that fails after changing a row leaves no row, no links and nothing queued", () =>
      run(Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const commands = yield* Commands.Commands
        const first = yield* board
        const failed = yield* Effect.flip(commands.write({ commandId: cmd(), rpc: "test.write" }, ({ now, caller }) =>
          sql`INSERT INTO comments (id, task_id, body, actor_id, created_at, updated_at)
            VALUES ('c1', ${first.id}, 'Blocked by CEL-2', ${caller.actorId}, ${now}, ${now})`.pipe(
            Effect.andThen(Effect.fail({ _tag: "Invalid" as const, field: "x", reason: "no" })),
          )))
        expect(failed).toMatchObject({ _tag: "Invalid" })
        expect(yield* sql`SELECT id FROM comments`).toEqual([])
        expect(yield* links).toEqual({ rows: [], pending: 0 })
      })))

    it.effect("a retry of a write returns its receipt and derives nothing", () =>
      run(Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const commands = yield* Commands.Commands
        const first = yield* board
        const commandId = cmd()
        const change = ({ now, caller }: Commands.WriteContext) =>
          sql`INSERT INTO comments (id, task_id, body, actor_id, created_at, updated_at)
            VALUES ('c1', ${first.id}, 'Blocked by CEL-2', ${caller.actorId}, ${now}, ${now})`.pipe(Effect.as("ok"))
        yield* commands.write({ commandId, rpc: "test.write" }, change)
        // Something queued behind the receipt's back stays queued: the retry returns before the flush.
        yield* sql`INSERT INTO links_pending (type, id) VALUES ('comment', 'c1')`
        yield* commands.write({ commandId, rpc: "test.write" }, change)
        expect((yield* links).pending).toBe(1)
      })))
  })
})
