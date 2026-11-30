// Migration 0034_events_workspace_columns (CEL-45): a partial index on the events that belong to no project
// (column changes), so the Activity tab's column read skips every project's own events in the workspace.
// Additive only: no row changes, and a second run changes nothing.
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as Migrations from "../Migrations.ts"
import * as Sqlite from "../Sqlite.ts"

describe("migration 0034_events_workspace_columns", () => {
  it.effect("the Activity column read uses the partial index", () =>
    Effect.gen(function* () {
      yield* Migrations.run
      yield* Migrations.run
      const sql = yield* SqlClient.SqlClient
      const plan = yield* sql<{ detail: string }>`EXPLAIN QUERY PLAN SELECT * FROM events
        WHERE workspace_id = 'w' AND project_id IS NULL AND seq > 1 AND seq < 9 AND type IN ('status.created')`
      expect(plan.map((p) => p.detail).join("\n")).toContain("events_workspace_columns")
      expect(yield* sql`PRAGMA integrity_check`).toEqual([{ integrity_check: "ok" }])
    }).pipe(Effect.provide(Sqlite.layer(":memory:"))))
})
