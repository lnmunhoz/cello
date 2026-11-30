// The events that belong to no project (column changes: status.created, status.deleted, ...) get a partial
// index of their own (CEL-45). The Activity tab reads them per workspace, and `events_workspace` would walk
// every project's events in that workspace to find them. Additive only: no row changes.
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE INDEX IF NOT EXISTS events_workspace_columns ON events (workspace_id, seq) WHERE project_id IS NULL`
})
