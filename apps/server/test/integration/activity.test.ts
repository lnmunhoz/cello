// `activity.list` over a real socket (CEL-45): a project's changes, newest first, paged back to its first,
// and filtered by who made them. What the query keeps and leaves out is in ActivityService.test.ts.
import { newCommandId } from "@cello/client/client"
import { isReadable } from "@cello/contract/events"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { AGENT_SOURCE, connect, startServer, tempDataDir } from "./harness.ts"

describe("activity.list", () => {
  it.live("pages a project's changes back to the first, and keeps one source's when asked", () =>
    Effect.gen(function* () {
      const { port } = yield* startServer(yield* tempDataDir)
      const human = yield* connect(port)
      const agent = yield* connect(port, AGENT_SOURCE)
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
      const { result: task } = yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Activity tab" })
      const { result: comment } = yield* agent["comment.add"]({ commandId: newCommandId(), taskId: task.id, body: "On it." })

      const first = yield* human["activity.list"]({ project: { key: "CEL" }, limit: 1 })
      expect(first.events.map((e) => e.type)).toEqual(["comment.added"])
      const last = yield* human["activity.list"]({ project: { key: "CEL" }, limit: 1, before: first.next! })
      expect(last.events.map((e) => e.type)).toEqual(["task.created"])
      expect(last.next).toBeNull()

      const fromAgent = yield* human["activity.list"]({ project: { key: "CEL" }, actorIds: [comment.actorId] })
      expect(fromAgent.events.filter(isReadable).map((e) => [e.type, e.source])).toEqual([["comment.added", "Claude Code"]])
      expect(fromAgent.actorIds).toContain(task.createdByActorId)

      expect(yield* Effect.flip(human["activity.list"]({ project: { key: "CEL" }, limit: 500 }))).toMatchObject({ _tag: "Invalid", field: "limit" })
    }).pipe(Effect.scoped))
})
