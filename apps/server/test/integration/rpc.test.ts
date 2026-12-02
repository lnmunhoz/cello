// The RPC surface over a real socket: tagged errors arrive intact, retries are safe, and only local
// pages may connect.
import { newCommandId } from "@cello/client/client"
import { SOURCE_HEADER } from "@cello/contract/rpcs"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { AGENT_SOURCE, connect, startServer, tempDataDir } from "./harness.ts"

describe("rpc", () => {
  it.live("tagged errors and command receipts work over the wire", () =>
    Effect.gen(function* () {
      const { port } = yield* startServer(yield* tempDataDir)
      const client = yield* connect(port)
      const workspaceId = (yield* client["snapshot.get"]({})).workspaces[0]!.id
      const create = { commandId: newCommandId(), workspaceId, name: "ThaiLookup", key: "THAI" }
      const first = yield* client["project.create"](create)
      expect(yield* client["project.create"](create)).toEqual(first)

      const taken = yield* Effect.flip(client["project.create"]({ ...create, commandId: newCommandId(), name: "Other" }))
      expect(taken).toMatchObject({ _tag: "KeyTaken", key: "THAI", projectName: "ThaiLookup" })

      const { result: task } = yield* client["task.create"]({ commandId: newCommandId(), projectId: first.result.id, title: "T" })
      // An agent edits the task; this client's stale version is now a conflict naming the agent.
      const agent = yield* connect(port, AGENT_SOURCE)
      yield* agent["task.update"]({ commandId: newCommandId(), id: task.id, expectedVersion: 1, title: "T2" })
      const conflict = yield* Effect.flip(
        client["task.update"]({ commandId: newCommandId(), id: task.id, expectedVersion: 1, title: "T3" }),
      )
      expect(conflict).toMatchObject({ _tag: "VersionConflict", currentVersion: 2, changedBy: "Claude Code" })
    }).pipe(Effect.scoped))

  it.live("an agent edits and deletes only its own comments; the human, any (CEL-244)", () =>
    Effect.gen(function* () {
      const { port } = yield* startServer(yield* tempDataDir)
      const human = yield* connect(port)
      const agent = yield* connect(port, AGENT_SOURCE)
      const other = yield* connect(port, { [SOURCE_HEADER]: "Codex" })
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      const { result: project } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
      const { result: task } = yield* human["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "T" })
      const { result: lucas } = yield* human["comment.add"]({ commandId: newCommandId(), taskId: task.id, body: "Lucas here" })
      const { result: mine } = yield* agent["comment.add"]({ commandId: newCommandId(), taskId: task.id, body: "Claude here" })

      const refused = { _tag: "Invalid", field: "id", reason: "that comment is someone else's: an agent can edit or delete only its own" }
      expect(yield* Effect.flip(agent["comment.edit"]({ commandId: newCommandId(), id: lucas.id, body: "Mine now" }))).toMatchObject(refused)
      expect(yield* Effect.flip(agent["comment.delete"]({ commandId: newCommandId(), id: lucas.id }))).toMatchObject(refused)
      expect(yield* Effect.flip(other["comment.edit"]({ commandId: newCommandId(), id: mine.id, body: "Codex now" }))).toMatchObject(refused)
      expect((yield* agent["comment.edit"]({ commandId: newCommandId(), id: mine.id, body: "Claude, fixed" })).result.body).toBe("Claude, fixed")
      expect((yield* human["comment.edit"]({ commandId: newCommandId(), id: mine.id, body: "Lucas fixed it" })).result.body).toBe("Lucas fixed it")
      expect((yield* human["comment.delete"]({ commandId: newCommandId(), id: mine.id })).result.deletedAt).not.toBeNull()
      const { comments } = yield* human["task.get"]({ key: "CEL-1" })
      expect(comments.find((c) => c.id === lucas.id)?.body).toBe("Lucas here")
    }).pipe(Effect.scoped))

  it.live("refuses requests from other origins or hosts", () =>
    Effect.gen(function* () {
      const { port } = yield* startServer(yield* tempDataDir)
      const status = (headers: Record<string, string>) =>
        Effect.promise(() => fetch(`http://127.0.0.1:${port}/rpc`, { headers }).then((r) => r.status))
      expect(yield* status({ origin: "http://evil.example" })).toBe(403)
      expect(yield* status({ origin: `http://localhost:${port}`, upgrade: "websocket" })).not.toBe(403)
      expect(yield* status({ origin: "http://localhost:5199" })).not.toBe(403)
    }).pipe(Effect.scoped))
})
