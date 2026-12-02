import { Caller, CallerMiddleware, SOURCE_HEADER } from "@cello/contract/rpcs"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Headers from "effect/http/Headers"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import * as Seed from "../persistence/Seed.ts"
import { services, TEST_HUMAN } from "../testing/TestLayers.ts"
import * as CallerLayer from "./CallerMiddleware.ts"

/** Runs the real middleware around a handler that reports the caller it sees. */
const callerFor = (headers: Record<string, string>) =>
  Effect.gen(function* () {
    const middleware = yield* CallerMiddleware
    const seen = yield* middleware(Effect.service(Caller) as any, {
      client: {} as any,
      requestId: 0n as any,
      rpc: {} as any,
      remoteParentSpan: undefined,
      payload: {},
      headers: Headers.fromInput(headers),
    })
    return seen as unknown as Caller["Service"]
  })

const run = <A, E>(effect: Effect.Effect<A, E, any>) =>
  effect.pipe(Effect.provide(CallerLayer.layer.pipe(Layer.provideMerge(services()))), Effect.scoped) as Effect.Effect<A, E>

describe("CallerMiddleware (CEL-232)", () => {
  it.effect("a browser or headerless request is the human, with no source", () =>
    run(Effect.gen(function* () {
      const human = yield* Seed.HumanActor
      expect(yield* callerFor({ origin: "http://localhost:5199" })).toEqual({ actorId: human.id, source: null })
      expect(yield* callerFor({ [SOURCE_HEADER]: "  " })).toEqual({ actorId: human.id, source: null })
      expect(human.name).toBe(TEST_HUMAN)
    })))

  it.effect("a source is one agent actor named after it, made on its first call and reused after", () =>
    run(Effect.gen(function* () {
      const first = yield* callerFor({ [SOURCE_HEADER]: "Claude Code · T3 Code" })
      const again = yield* callerFor({ [SOURCE_HEADER]: " Claude Code · T3 Code " })
      const other = yield* callerFor({ [SOURCE_HEADER]: "CLI" })
      expect(first).toEqual({ actorId: expect.any(String), source: "Claude Code · T3 Code" })
      expect(again).toEqual(first)
      expect(other.actorId).not.toBe(first.actorId)
      const sql = yield* SqlClient.SqlClient
      const actors = yield* sql<{ name: string; client: string; kind: string }>`SELECT name, client, kind FROM actors WHERE kind = 'agent' ORDER BY name`
      expect(actors).toEqual([
        { name: "CLI", client: "CLI", kind: "agent" },
        { name: "Claude Code · T3 Code", client: "Claude Code · T3 Code", kind: "agent" },
      ])
    })))

  it.effect("an actor an older build made for a client (\"Claude Code\") is the source of that name", () =>
    run(Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO actors (id, kind, name, client, color, created_at) VALUES ('old', 'agent', 'Claude Code', 'Claude Code', '#000000', 1)`
      expect(yield* callerFor({ [SOURCE_HEADER]: "Claude Code" })).toEqual({ actorId: "old", source: "Claude Code" })
    })))
})
