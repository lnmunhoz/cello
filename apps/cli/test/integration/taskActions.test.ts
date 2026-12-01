// CEL-153: TaskActions against a real server. Names resolve before anything is written, every RPC gets its
// own command id, and a batch stops at the first failure with what committed before it.
import { CelloClient, newCommandId } from "@cello/client/client"
import { SOURCE_HEADER } from "@cello/contract/rpcs"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { connect } from "../../../server/test/integration/harness.ts"
import { commandIds, TaskActions } from "../../src/actions/TaskActions.ts"

/** Project CEL with CEL-1 "Sidebar" and CEL-2 "Toolbar", milestone M3 and labels ui and server. */
const setup = Effect.gen(function* () {
  const { port } = yield* startServer(yield* tempDataDir)
  const human = yield* connect(port)
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
  for (const title of ["Sidebar", "Toolbar"]) yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title })
  yield* human["milestone.create"]({ commandId: newCommandId(), projectId: project.id, name: "M3" })
  for (const name of ["ui", "server"]) yield* human["label.create"]({ commandId: newCommandId(), projectId: project.id, name, color: "#3B82F6" })
  const actions = yield* Effect.service(TaskActions).pipe(Effect.provide(TaskActions.layer.pipe(Layer.provide(Layer.succeed(CelloClient)(human)))))
  const task = (key: string) => human["task.get"]({ key })
  return { human, actions, task, port, project: { key: "CEL" } }
})

describe("TaskActions", () => {
  // One id for both RPCs would return the first's receipt for the second and write nothing.
  it.live("edit title and milestone in one call writes both", () =>
    Effect.gen(function* () {
      const { actions, task } = yield* setup
      const outcome = yield* actions.change(commandIds.fromBase("chat:s1:tu1"), { items: [{ key: "cel-1", title: "Sidebar v2", milestone: "m3" }] })
      expect(outcome.failed).toBeNull()
      expect(outcome.used).toEqual(["chat:s1:tu1:0:update", "chat:s1:tu1:0:milestone"])
      expect(outcome.committed).toEqual(outcome.used)
      const { task: after, milestones } = yield* task("CEL-1")
      expect(after.title).toBe("Sidebar v2")
      expect(after.milestoneId).toBe(milestones.find((m) => m.name === "M3")!.id)
    }).pipe(Effect.scoped))

  it.live("ids are <base>:<item>:<rpc>, in the order update, labels, milestone, move", () =>
    Effect.gen(function* () {
      const { actions, task } = yield* setup
      const outcome = yield* actions.change(commandIds.fromBase("b"), {
        items: [{ key: "CEL-1", column: "todo" }, { key: "CEL-2", priority: "high", addLabels: ["UI"], milestone: "M3", column: "Done" }],
      })
      expect(outcome.used).toEqual(["b:0:move", "b:1:update", "b:1:labels", "b:1:milestone", "b:1:move"])
      expect(outcome.committed).toEqual(outcome.used)
      expect(outcome.result.map((r) => r.moved?.result.key)).toEqual(["CEL-1", "CEL-2"])
      expect((yield* task("CEL-2")).task).toMatchObject({ priority: 2, version: 5 })
    }).pipe(Effect.scoped))

  it.live("a name that matches nothing fails before anything is written, with every unknown name", () =>
    Effect.gen(function* () {
      const { actions, task } = yield* setup
      const error = yield* Effect.flip(actions.change(commandIds.fromBase("b"), {
        items: [{ key: "CEL-1", title: "Never", addLabels: ["uii", "zebra"], milestone: "M9" }],
      }))
      expect(error).toMatchObject({
        _tag: "NamesNotFound",
        problems: [
          { kind: "label", name: "uii", close: ["ui"], projectKey: "CEL" },
          { kind: "label", name: "zebra", close: [], projectKey: "CEL" },
          { kind: "milestone", name: "M9", names: ["M3"], projectKey: "CEL" },
        ],
      })
      expect((yield* task("CEL-1")).task.title).toBe("Sidebar")
    }).pipe(Effect.scoped))

  it.live("a batch that fails at item 3 returns two committed, the failure, and runs nothing after it", () =>
    Effect.gen(function* () {
      const { actions, human, project } = yield* setup
      const outcome = yield* actions.create(commandIds.fromBase("c"), { project, items: [{ title: "A" }, { title: "B" }, { title: "  " }, { title: "D" }] })
      expect(outcome.result.map((w) => w.result.title)).toEqual(["A", "B"])
      expect(outcome.failed).toMatchObject({ item: 2, rpc: "create", error: { _tag: "Invalid", field: "title" } })
      expect(outcome.used).toEqual(["c:0:create", "c:1:create", "c:2:create"])
      expect(outcome.committed).toEqual(["c:0:create", "c:1:create"])
      expect((yield* human["task.list"]({ project, status: "Backlog" })).tasks.map((t) => t.title).sort()).toEqual(["A", "B", "Sidebar", "Toolbar"])
    }).pipe(Effect.scoped))

  // The board checks the version on every task write, labels and milestone too; expect's keys match in any case.
  it.live("a task changed since the preview is refused, after the items before it committed", () =>
    Effect.gen(function* () {
      const { actions, task, port } = yield* setup
      const seen = (yield* task("CEL-2")).task
      const other = yield* connect(port, { [SOURCE_HEADER]: "Codex" })
      yield* other["task.update"]({ commandId: newCommandId(), id: seen.id, expectedVersion: seen.version, title: "Toolbar (edited)" })
      const outcome = yield* actions.change(commandIds.fromBase("v"), {
        items: [{ key: "CEL-1", addLabels: ["ui"] }, { key: "CEL-2", addLabels: ["ui"] }],
        expect: { "cel-1": 1, "cel-2": seen.version },
      })
      expect(outcome.committed).toEqual(["v:0:labels"])
      expect(outcome.failed).toMatchObject({ item: 1, rpc: "labels", error: { _tag: "VersionConflict", currentVersion: seen.version + 1 } })
      expect((yield* task("CEL-2")).task.labelIds).toEqual([])
    }).pipe(Effect.scoped))

  // Every task is read before the first write, so a second item for one task would carry a stale version.
  it.live("a batch naming one task twice is refused before anything is written", () =>
    Effect.gen(function* () {
      const { actions, task } = yield* setup
      const error = yield* Effect.flip(actions.change(commandIds.fromBase("d"), { items: [{ key: "CEL-1", title: "One" }, { key: "cel-1", column: "Done" }] }))
      expect(error).toMatchObject({ _tag: "Invalid", field: "items" })
      expect((yield* task("CEL-1")).task.version).toBe(1)
    }).pipe(Effect.scoped))

  // A tool call replayed after it died part way: its own receipts aren't someone else's change.
  it.live("a replay with the same base id and versions finishes what the first run didn't", () =>
    Effect.gen(function* () {
      const { actions, task } = yield* setup
      const call = { key: "CEL-1", title: "Sidebar v2", addLabels: ["ui"] }
      // The first run commits update and labels, then dies before the move.
      yield* actions.change(commandIds.fromBase("r"), { items: [call], expect: { "CEL-1": 1 } })
      const replay = yield* actions.change(commandIds.fromBase("r"), { items: [{ ...call, column: "Done" }], expect: { "CEL-1": 1 } })
      expect(replay.failed).toBeNull()
      expect(replay.committed).toEqual(["r:0:update", "r:0:labels", "r:0:move"])
      const { task: after, statuses } = yield* task("CEL-1")
      expect(after).toMatchObject({ title: "Sidebar v2", version: 4, statusId: statuses.find((s) => s.name === "Done")!.id })
      expect(after.labelIds).toHaveLength(1)
    }).pipe(Effect.scoped))

  it.live("a milestone changed by someone else since the preview is refused by the board", () =>
    Effect.gen(function* () {
      const { actions, task, port } = yield* setup
      const seen = (yield* task("CEL-1")).task
      const other = yield* connect(port, { [SOURCE_HEADER]: "Codex" })
      yield* other["task.update"]({ commandId: newCommandId(), id: seen.id, expectedVersion: seen.version, priority: 1 })
      const outcome = yield* actions.change(commandIds.fromBase("m"), { items: [{ key: "CEL-1", milestone: "M3" }], expect: { "CEL-1": seen.version } })
      expect(outcome.failed).toMatchObject({ item: 0, rpc: "milestone", error: { _tag: "VersionConflict", changedBy: "Codex" } })
      expect((yield* task("CEL-1")).task.milestoneId).toBeNull()
    }).pipe(Effect.scoped))

  it.live("a change sets due date and parent, and places the task before another", () =>
    Effect.gen(function* () {
      const { actions, human, task, project } = yield* setup
      yield* actions.create(commandIds.fresh, { project, items: [{ title: "Third", column: "Todo", dueDate: "2026-12-24" }] })
      expect((yield* task("CEL-3")).task.dueDate).toBe("2026-12-24")
      const outcome = yield* actions.change(commandIds.fromBase("p"), {
        items: [{ key: "CEL-1", dueDate: "2026-12-31", parent: "CEL-2", column: "Todo", before: "CEL-3" }],
      })
      expect(outcome.used).toEqual(["p:0:update", "p:0:move"])
      const { task: after, statuses } = yield* task("CEL-1")
      expect(after).toMatchObject({ dueDate: "2026-12-31", parentId: (yield* task("CEL-2")).task.id, statusId: statuses.find((s) => s.name === "Todo")!.id })
      const todo = (yield* human["task.list"]({ project, status: "Todo" })).tasks.map((t) => t.key)
      expect(todo.indexOf("CEL-1")).toBeLessThan(todo.indexOf("CEL-3"))
    }).pipe(Effect.scoped))

  it.live("names that match nothing in two projects each name their own project", () =>
    Effect.gen(function* () {
      const { actions, human } = yield* setup
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      const { result: thai } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Thai", key: "THAI" })
      yield* human["task.create"]({ commandId: newCommandId(), projectId: thai.id, title: "Lookup" })
      const error = yield* Effect.flip(actions.change(commandIds.fresh, { items: [{ key: "CEL-1", addLabels: ["nope"] }, { key: "THAI-1", milestone: "M3" }] }))
      expect(error).toMatchObject({ problems: [{ kind: "label", projectKey: "CEL" }, { kind: "milestone", projectKey: "THAI" }] })
    }).pipe(Effect.scoped))

  it.live("archive and comment take keys, and report their ids", () =>
    Effect.gen(function* () {
      const { actions, task } = yield* setup
      const commented = yield* actions.comment(commandIds.fromBase("k"), { key: "cel-1", body: "Looks good" })
      expect(commented).toMatchObject({ result: { result: { body: "Looks good" } }, used: ["k:0:comment"], failed: null })
      const archived = yield* actions.archive(commandIds.fromBase("a"), { keys: ["CEL-1", "CEL-2"] })
      expect(archived.used).toEqual(["a:0:archive", "a:1:archive"])
      expect((yield* task("CEL-2")).task.archivedAt).not.toBeNull()
    }).pipe(Effect.scoped))

  it.live("list filters by priority and cuts to the limit; an unknown priority is a name problem", () =>
    Effect.gen(function* () {
      const { actions, project } = yield* setup
      const all = yield* actions.list({ project, column: "backlog", limit: 1 })
      expect(all).toMatchObject({ total: 2, truncated: true })
      expect(all.tasks).toHaveLength(1)
      expect((yield* actions.list({ project, column: "backlog", priority: "high" })).tasks).toEqual([])
      expect(yield* Effect.flip(actions.list({ project, priority: "asap" }))).toMatchObject({ _tag: "NamesNotFound", problems: [{ kind: "priority" }] })
    }).pipe(Effect.scoped))
})
