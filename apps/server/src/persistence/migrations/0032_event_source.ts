// Where each change came from (CEL-232): the tool that ran the CLI ("Claude Code · T3 Code", "Codex", "CLI"),
// null for the human on the board. Additive only: one nullable column, so it's safe on a live board. Older
// events keep their session, subagent and model columns, unread; nothing is backfilled or deleted.
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`ALTER TABLE events ADD COLUMN source TEXT`
})
