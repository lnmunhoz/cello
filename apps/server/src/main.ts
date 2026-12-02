// Server entry: lock, migrations, seed, HTTP + /rpc. Config comes from the environment:
//   CELLO_DATA_DIR  required; dev uses <repo>/.cello, production ~/.cello
//   CELLO_PORT      default 4747
//   CELLO_HOST, CELLO_ALLOWED_HOSTS, CELLO_SERVER_TOKEN, CELLO_SERVER_TOKEN_FILE  serving other machines: server/listen.ts
//   CELLO_BUILD_COMMIT  the commit `server.build` reports; default: this checkout's HEAD
import { messageOf } from "@cello/domain/error"
import * as fs from "node:fs"
import { DEFAULT_PORT } from "@cello/host/serverLock"
import * as BunRuntime from "@effect/platform-bun/BunRuntime"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { buildCommit } from "./build/git.ts"
import { gitUserName } from "./humanName.ts"
import * as Server from "./server.ts"
import { type Listen, listenFromEnv } from "./server/listen.ts"

/** Says why the server can't start, on stderr, and exits. */
const refuse: (message: string) => never = (message) => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const dataDir = process.env.CELLO_DATA_DIR
if (!dataDir) refuse("Set CELLO_DATA_DIR to the folder for the database (dev: <repo>/.cello).")
const port = Number(process.env.CELLO_PORT ?? DEFAULT_PORT)
let listen: Listen
try {
  listen = listenFromEnv(process.env, (file) => fs.readFileSync(file, "utf8"))
} catch (error) {
  refuse(messageOf(error))
}

Layer.launch(Server.layer({ ...listen, dataDir, port, humanName: gitUserName(), commit: buildCommit(process.env, import.meta.dir), checkout: import.meta.dir })).pipe(
  Effect.catchTag(["ServerAlreadyRunning", "BoardTooNew", "ListenRefused"], (error) =>
    Console.error(error.message).pipe(Effect.andThen(Effect.sync(() => process.exit(1))))),
  BunRuntime.runMain,
)
