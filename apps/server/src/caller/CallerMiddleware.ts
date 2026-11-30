// Who is calling, from the request's `x-cello-source` header (CEL-232). The board sends none: the human.
// The CLI sends the tool that ran it ("Claude Code · T3 Code", "CLI"), and each source is one agent actor,
// made the first time it calls, so its name is what comments, history lines and cursors show.
import { cleanSource } from "@cello/domain/origin"
import { colorFromSeed } from "@cello/domain/color"
import { Caller, CallerMiddleware, SOURCE_HEADER } from "@cello/contract/rpcs"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import { newId } from "../persistence/ids.ts"
import * as Seed from "../persistence/Seed.ts"

/** The caller a source names: the human for none, else the source's agent actor, made with its own color on its first call. */
export const callerOf = Effect.fn("CallerMiddleware.callerOf")(function* (source: string | null) {
  if (source === null) return { actorId: (yield* Seed.HumanActor).id, source: null }
  const sql = yield* SqlClient.SqlClient
  const actorId = yield* sql.withTransaction(Effect.gen(function* () {
    const found = yield* sql<{ id: string }>`SELECT id FROM actors WHERE kind = 'agent' AND client = ${source} ORDER BY created_at LIMIT 1`
    if (found[0]) return found[0].id
    const now = yield* Clock.currentTimeMillis
    const id = newId(now)
    yield* sql`INSERT INTO actors (id, kind, name, client, color, created_at)
      VALUES (${id}, 'agent', ${source}, ${source}, ${colorFromSeed(source)}, ${now})`
    return id
  }))
  return { actorId, source }
}, Effect.orDie)

export const layer = Layer.effect(CallerMiddleware, Effect.gen(function* () {
  const context = yield* Effect.context<SqlClient.SqlClient | Seed.HumanActor>()
  return CallerMiddleware.of((effect, { headers }) =>
    Effect.flatMap(Effect.provideContext(callerOf(cleanSource(headers[SOURCE_HEADER])), context), (caller) =>
      Effect.provideService(effect, Caller, caller)))
}))
