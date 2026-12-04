// The whole server as one layer: lock → database → migrations → seed → services → RPC over a
// WebSocket at /rpc on 127.0.0.1 (or CELLO_HOST, with a token: server/listen.ts, rpc/Auth.ts), comment and page files at /attachments/<id> (in <dataDir>/assets), the MCP tools at /mcp,
// plus the built web app when given, and the daily backup into <dataDir>/backups. It knows its build
// (version, commit, start time, the web app's stamp) for open tabs to compare with theirs (CEL-37), and
// records it in the build history before it serves (CEL-50). main.ts and
// `cello start` launch it; integration tests build it on port 0.
import * as path from "node:path"
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as RpcSerialization from "effect/rpc/RpcSerialization"
import * as RpcServer from "effect/rpc/RpcServer"
import { CelloRpcs } from "@cello/contract/rpcs"
import * as BackupSchedule from "./backup/BackupSchedule.ts"
import * as BackupService from "./backup/BackupService.ts"
import * as BuildHistory from "./build/BuildHistory.ts"
import * as BuildInfo from "./build/BuildInfo.ts"
import { commitsBetween, logBetween } from "./build/git.ts"
import * as CallerMiddleware from "./caller/CallerMiddleware.ts"
import * as Migrations from "./persistence/Migrations.ts"
import * as Seed from "./persistence/Seed.ts"
import * as Sqlite from "./persistence/Sqlite.ts"
import * as AllowedOrigins from "./rpc/AllowedOrigins.ts"
import * as Auth from "./rpc/Auth.ts"
import * as AssetStore from "./attachment/AssetStore.ts"
import * as Handlers from "./rpc/Handlers.ts"
import { DEFAULT_HOST, ListenRefused, listenProblem } from "./server/listen.ts"
import * as ServerLock from "./server/ServerLock.ts"
import * as Services from "./services.ts"
import * as Attachments from "./web/Attachments.ts"
import * as Login from "./web/Login.ts"
import * as Mcp from "./web/Mcp.ts"
import * as Uploads from "./web/Uploads.ts"
import * as WebFiles from "./web/WebFiles.ts"

export interface ServerOptions {
  /** Folder for the lock and the database. Never `~/.cello` in dev or tests. */
  readonly dataDir: string
  /** 0 picks a free port. */
  readonly port: number
  /** The address to listen on; 127.0.0.1 when left out. Any other than loopback needs `token`. */
  readonly host?: string | undefined
  /** Host names a proxy serves the board under (cello.box), allowed besides the loopback ones. They need `token`. */
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  /** The shared token every request must carry; left out, auth is off, as on the Mac. */
  readonly token?: string | undefined
  /** Name for the human actor on first start. */
  readonly humanName: string
  /** The built web app to serve on the same port. Dev leaves it out: Vite serves the app. */
  readonly web?: WebFiles.WebFiles | undefined
  /** The git commit this server was built from (build/git.ts), for `server.build`; null or left out when unknown. */
  readonly commit?: string | null | undefined
  /**
   * A git checkout with this build's history, where the build history reads the commits merged since the
   * previous build (CEL-50); without one (or when git can't tell) it takes the web build's own list.
   */
  readonly checkout?: string | null | undefined
  /**
   * The first-parent log (`%H%x09%s` lines, newest first) a build without a checkout carries, read when
   * there's no checkout or git can't tell (CEL-251): the Docker image's, from CELLO_COMMIT_LOG.
   */
  readonly commitLog?: string | undefined
  /** Take the daily backup (on unless false). Integration tests turn it off; the schedule has its own tests. */
  readonly autoBackup?: boolean | undefined
}

/**
 * How long a stopping server waits for open connections to close on their own before it closes them
 * (CEL-17). Board tabs hold a WebSocket open until the server closes it, so without this a stop waits
 * Bun's default 20 s. Clients reconnect by themselves; writes already running finish first
 * (Commands.write), then the database closes and the lock is released.
 */
const SHUTDOWN_GRACE = Duration.seconds(1)

/** The database is opened only after the lock is held: the layer needs `ServerLock`. */
const database = Layer.unwrap(Effect.map(Effect.service(ServerLock.ServerLock), (lock) => Sqlite.layer(lock.dbPath)))

const recordPort = Layer.effectDiscard(Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer
  const lock = yield* ServerLock.ServerLock
  if ("port" in server.address) yield* lock.recordPort(server.address.port)
}))

export const layer = (options: ServerOptions) => {
  const host = options.host ?? DEFAULT_HOST
  const allowedHosts = options.allowedHosts ?? []
  const token = options.token
  const problem = listenProblem({ host, allowedHosts, token })
  // Fails closed, before the lock or the database is touched.
  const guard = Layer.effectDiscard(problem === null ? Effect.void : Effect.fail(new ListenRefused({ reason: problem })))
  const storage = Seed.layer(options.humanName).pipe(
    Layer.provideMerge(Migrations.layerFor(path.resolve(options.dataDir))),
    Layer.provideMerge(database),
  )
  const assets = AssetStore.layer({ dir: path.join(options.dataDir, AssetStore.ASSETS_DIR) })
  const backups = BackupService.layer({ dir: path.join(options.dataDir, BackupService.BACKUPS_DIR) })
  const build = BuildInfo.layer({ commit: options.commit ?? null, web: options.web })
  const { checkout, commitLog } = options
  const history = BuildHistory.layer({
    changesBetween: checkout || commitLog
      ? (from, to) => (checkout ? commitsBetween(checkout, from, to) : null) ?? (commitLog ? logBetween(commitLog, from, to) : null)
      : undefined,
  })
  const app = history.pipe(
    Layer.provideMerge(Layer.mergeAll(Services.layer, backups, build)),
    Layer.provideMerge(storage),
    Layer.provideMerge(assets),
  )
  // The build is recorded before anything is served, so the first `builds.list` already names it running.
  const started = BuildHistory.recordOnStart.pipe(Layer.provideMerge(app))
  const rpc = RpcServer.layer(CelloRpcs).pipe(
    Layer.provide(Handlers.layer),
    Layer.provide(CallerMiddleware.layer),
    Layer.provideMerge(RpcServer.layerProtocolWebsocket({ path: "/rpc" })),
    Layer.provide(RpcSerialization.layerJson),
  )
  const origins = AllowedOrigins.layer(allowedHosts)
  // AllowedOrigins is added first, so it runs first: a foreign page gets 403 before the token is checked (401).
  const access = token === undefined ? origins : Layer.mergeAll(Auth.layer(token), Login.layer(token)).pipe(Layer.provideMerge(origins))
  // The MCP tools over HTTP (CEL-239), on the same handlers and caller middleware as /rpc.
  const mcp = Mcp.layer(allowedHosts).pipe(Layer.provide(Handlers.layer), Layer.provide(CallerMiddleware.layer))
  const api = Layer.mergeAll(rpc, mcp, Attachments.layer, Uploads.layer, access)
  const routes = options.web === undefined ? api : Layer.mergeAll(api, WebFiles.layer(options.web))
  const dailyBackup = options.autoBackup === false ? Layer.empty : BackupSchedule.layer
  return Layer.mergeAll(HttpRouter.serve(routes, { disableLogger: true }), recordPort, dailyBackup).pipe(
    Layer.provide(started),
    Layer.provideMerge(BunHttpServer.layer({ hostname: host, port: options.port, gracefulShutdownTimeout: SHUTDOWN_GRACE })),
    Layer.provideMerge(ServerLock.layer({ dataDir: options.dataDir, port: options.port })),
    Layer.provide(guard),
  )
}
