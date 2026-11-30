// `activity.list` over a real socket (CEL-45): the RPC round trip, and an agent's change carrying the source
// its connection named. What the query keeps, leaves out and pages is in ActivityService.test.ts.
import { newCommandId } from "@cello/client/client"
import { isReadable } from "@cello/contract/events"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { AGENT_SOURCE, connect, startServer, tempDataDir } from "./harness.ts"

describe("activity.list", () => {
  it.live("answers over the socket, with an agent's change named by its source", () =>
    Effect.gen(function* () {
      const { port } = yield* startServer(yield* tempDataDir)
      const human = yield* connect(port)
      const agent = yield* connect(port, AGENT_SOURCE)
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
      const { result: task } = yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Activity tab" })
      yield* agent["comment.add"]({ commandId: newCommandId(), taskId: task.id, body: "On it." })

      const page = yield* human["activity.list"]({ project: { key: "CEL" } })
      expect(page.events.filter(isReadable).map((e) => [e.type, e.source])).toEqual([["comment.added", "Claude Code"], ["task.created", null]])
    }).pipe(Effect.scoped))
})
