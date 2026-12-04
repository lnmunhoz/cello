// `cello start`: the server on 127.0.0.1:${CELLO_PORT:-4747} with data in ${CELLO_DATA_DIR:-~/.cello},
// serving the built web app on the same port (CELLO_WEB_DIR's, else the built-in one). Runs until stopped.
// CELLO_HOST, CELLO_ALLOWED_HOSTS and CELLO_SERVER_TOKEN(_FILE) serve it to other machines (@cello/server/server/listen).
// CELLO_COMMIT_LOG names a stored git log for the build history's list of changes, where there's no checkout (Docker).
import { messageOf } from "@cello/domain/error"
import * as fs from "node:fs"
import { gitUserName } from "@cello/server/humanName"
import * as Server from "@cello/server/server"
import { listenFromEnv, listenUrl } from "@cello/server/server/listen"
import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as HttpServer from "effect/http/HttpServer"
import { portOf } from "@cello/host/serverLock"
import { CliEnv, dataDirOf } from "./env.ts"
import { CliFailure } from "./errors.ts"
import { webFor } from "./web.ts"

/** The stored git log CELLO_COMMIT_LOG names; left out when unset or unreadable, as the history then lists no changes. */
const readCommitLog = (file: string | undefined): string | undefined => {
  if (!file) return undefined
  try {
    return fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

export const start = Effect.gen(function* () {
  const { env, web, build } = yield* CliEnv
  const port = portOf(env)
  const dataDir = dataDirOf(env)
  const listen = yield* Effect.try({
    try: () => listenFromEnv(env, (file) => fs.readFileSync(file, "utf8")),
    catch: (error) => new CliFailure({ message: messageOf(error) }),
  })
  const warnings: string[] = []
  const files = webFor(env, web, (message) => warnings.push(message))
  const commitLog = readCommitLog(env.CELLO_COMMIT_LOG)
  for (const warning of warnings) yield* Console.error(warning)
  return yield* Effect.scoped(Effect.gen(function* () {
    const context = yield* Layer.build(Server.layer({ ...listen, dataDir, port, humanName: gitUserName(), web: files, commit: build?.commit ?? null, checkout: build?.checkout, commitLog }))
    const address = Context.get(context, HttpServer.HttpServer).address
    const bound = "port" in address ? address.port : port
    // The desktop app's parseBanner reads this line: for 127.0.0.1 it must stay byte for byte the same.
    yield* Console.log(`Cello is running at ${listenUrl(listen.host, bound)} (data in ${dataDir}${files ? "" : "; no web app found"})`)
    return yield* Effect.never
  }))
}).pipe(
  Effect.catchTag(["ServerAlreadyRunning", "ListenRefused"], (error) => Effect.fail(new CliFailure({ message: error.message }))),
  // A board a newer Cello migrated (CEL-149): the desktop app shows this line in its window.
  Effect.catchTag("BoardTooNew", (error) => Effect.fail(new CliFailure({ message: error.message }))),
  Effect.catchTag("ServeError", () =>
    Effect.fail(new CliFailure({ message: "Couldn't listen on that port; another program is using it. Set CELLO_PORT to another port." }))),
)
