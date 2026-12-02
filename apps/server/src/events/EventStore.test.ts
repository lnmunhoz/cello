// The events table's reads. `recent` is what `cello context` shows as Recent activity.
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import { database } from "../testing/TestLayers.ts"
import { MIGRATION_COMMAND_PREFIX } from "@cello/domain/activity"
import * as EventStore from "./EventStore.ts"

const context = (commandId: string, ts: number): EventStore.EventContext => ({
  ts, commandId, actorId: "human", source: null, workspaceId: "w", projectId: "p",
})

describe("EventStore.recent", () => {
  it.effect("leaves out the events a migration wrote (CEL-113), so they don't fill Recent activity right after a deploy", () =>
    Effect.gen(function* () {
      const store = yield* EventStore.EventStore
      yield* store.append({ type: "task.milestone_changed", id: "t1", version: 2, before: null, after: "m3", fromLabels: ["M3"] }, context(`${MIGRATION_COMMAND_PREFIX}0024_milestones`, 1))
      yield* store.append({ type: "task.milestone_changed", id: "t2", version: 2, before: null, after: "m3" }, context("cmd-1", 2))
      yield* store.append({ type: "task.archived", id: "t3", version: 2 }, context("cmd-2", 3))
      const recent = yield* store.recent("p", 10)
      expect(recent.map((e) => e.commandId)).toEqual(["cmd-2", "cmd-1"])
      // The task's own history keeps it.
      expect((yield* store.history("t1")).map((e) => e.type)).toEqual(["task.milestone_changed"])
    }).pipe(Effect.provide(EventStore.layer.pipe(Layer.provideMerge(database())))))
})

describe("events Cello no longer writes (CEL-231)", () => {
  it.effect("an old wake row in the events table still loads, without its payload", () =>
    Effect.gen(function* () {
      const store = yield* EventStore.EventStore
      const sql = yield* SqlClient.SqlClient
      // As the removed wake service wrote it: its task as the entity, a payload this build no longer reads.
      const payload = JSON.stringify({ taskId: "t1", session: "s1", reason: "no_transcript" })
      yield* sql`
        INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, session_id,
                            agent_id, model, effort, schema_version, payload, created_at)
        VALUES (5, 'session.not_woken', 'session', 't1', 'w', 'p', 'cmd-old', 'human', NULL, NULL, NULL, NULL, 1, ${payload}, 5)`
      yield* store.append({ type: "task.archived", id: "t1", version: 2 }, context("cmd-new", 6))

      const history = yield* store.history("t1")
      expect(history.map((e) => e.type)).toEqual(["session.not_woken", "task.archived"])
      expect(history[0]).not.toHaveProperty("reason")
      expect((yield* store.readAfter({ workspaceId: "w", projectId: "p" }, 0)).map((e) => e.type)).toEqual(["session.not_woken", "task.archived"])
    }).pipe(Effect.provide(EventStore.layer.pipe(Layer.provideMerge(database())))))
})

describe("each change's source (CEL-232)", () => {
  it.effect("a new event stores the source it came from; the human's has none", () =>
    Effect.gen(function* () {
      const store = yield* EventStore.EventStore
      yield* store.append({ type: "task.archived", id: "t1", version: 2 }, { ...context("cmd-1", 1), actorId: "a1", source: "Claude Code · T3 Code" })
      yield* store.append({ type: "task.unarchived", id: "t1", version: 3 }, context("cmd-2", 2))
      expect((yield* store.history("t1")).map((e) => [e.type, e.actorId, e.source])).toEqual([
        ["task.archived", "a1", "Claude Code · T3 Code"],
        ["task.unarchived", "human", null],
      ])
    }).pipe(Effect.provide(EventStore.layer.pipe(Layer.provideMerge(database())))))

  it.effect("rows older builds wrote still load: their session columns are ignored, and removed event types keep only their envelope", () =>
    Effect.gen(function* () {
      const store = yield* EventStore.EventStore
      const sql = yield* SqlClient.SqlClient
      const old = (seq: number, type: string, entityType: string, payload: unknown) => sql`
        INSERT INTO events (ts, type, entity_type, entity_id, workspace_id, project_id, command_id, actor_id, session_id,
                            agent_id, model, effort, schema_version, payload, created_at)
        VALUES (${seq}, ${type}, ${entityType}, 't1', 'w', 'p', ${`cmd-${seq}`}, 'agent-1', 's1', 'sub-1', 'claude-opus', 'high', 1,
                ${JSON.stringify(payload)}, ${seq})`
      yield* old(1, "task.archived", "task", { id: "t1", version: 2, sessionId: "s1" })
      yield* old(2, "task.claimed", "task", { id: "t1", version: 3, sessionId: "s1", stage: "building" })
      yield* old(3, "review.submitted", "review", { taskId: "t1", review: { id: "r1" } })
      yield* old(4, "ask.created", "ask", { taskId: "t1", ask: { id: "q1" } })
      yield* old(5, "tests.finished", "tests", { taskId: "t1", run: { label: "unit tests" } })
      yield* old(6, "comment.delivered", "comment", { commentId: "c1", taskId: "t1" })

      const history = yield* store.history("t1")
      expect(history.map((e) => [e.type, e.actorId, e.source ?? null])).toEqual([
        ["task.archived", "agent-1", null],
        ["task.claimed", "agent-1", null],
        ["review.submitted", "agent-1", null],
        ["ask.created", "agent-1", null],
        ["tests.finished", "agent-1", null],
        ["comment.delivered", "agent-1", null],
      ])
      expect(history[0]).not.toHaveProperty("sessionId")
      expect(history[1]).not.toHaveProperty("stage")
      // None of the removed kinds fill Recent activity.
      expect((yield* store.recent("p", 10)).map((e) => e.type)).toEqual(["task.archived"])
    }).pipe(Effect.provide(EventStore.layer.pipe(Layer.provideMerge(database())))))
})
