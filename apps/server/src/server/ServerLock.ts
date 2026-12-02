// One server per data folder. Before the database is opened, the server creates `server.lock`
// exclusively and writes its pid, port and machine (os.hostname()) into it. A second server finds the
// file, sees the pid is alive, and stops with ServerAlreadyRunning naming the running one. A lock this
// machine wrote is taken over when its pid is dead, or is this process's own and not held by it (in
// Docker a restarted server can get the pid the crashed one wrote, CEL-237). A lock another machine
// (another container on the same folder) wrote is never taken over: its pid means nothing here.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { DB_FILE, type LockInfo, lockPath, readLock } from "@cello/host/serverLock"
import { errnoCode } from "../process/errnoCode.ts"
import { isAlive } from "../process/isAlive.ts"

export class ServerAlreadyRunning extends Schema.TaggedError<ServerAlreadyRunning>()("ServerAlreadyRunning", {
  dataDir: Schema.String,
  pid: Schema.Number,
  port: Schema.Number,
}) {
  override get message(): string {
    return `Cello is already running for ${this.dataDir} (pid ${this.pid}, http://127.0.0.1:${this.port}).`
  }
}

export class ServerLock extends Context.Service<ServerLock, {
  readonly dataDir: string
  /** The database file inside the data folder; only open it while holding the lock. */
  readonly dbPath: string
  /** Rewrites the lock with the port actually bound (it may have been 0). */
  readonly recordPort: (port: number) => Effect.Effect<void>
}>()("cello/ServerLock") {}

/** Whether a lock found in a data folder was left behind and may be taken over (see the top of this file). */
export const isStale = (lock: LockInfo, here: {
  readonly hostname: string
  readonly pid: number
  /** This process holds this very lock (a second server in one process, as tests start them). */
  readonly held: boolean
  readonly isAlive: (pid: number) => boolean
}): boolean =>
  (lock.host ?? here.hostname) === here.hostname && (lock.pid === here.pid ? !here.held : !here.isAlive(lock.pid))

/** Lock files this process holds right now. */
const held = new Set<string>()

const lockText = (port: number) => JSON.stringify({ pid: process.pid, port, host: os.hostname() })

/** Creates the lock file exclusively, taking over a stale one; fails if a live server holds it. */
const tryAcquire = (dataDir: string, file: string, port: number): Effect.Effect<void, ServerAlreadyRunning> =>
  Effect.suspend(() => {
    fs.mkdirSync(dataDir, { recursive: true })
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(file, "wx")
        fs.writeSync(fd, lockText(port))
        fs.closeSync(fd)
        held.add(file)
        return Effect.void
      } catch (error) {
        if (errnoCode(error) !== "EEXIST") throw error
        const holder = readLock(file)
        if (holder && !isStale(holder, { hostname: os.hostname(), pid: process.pid, held: held.has(file), isAlive })) {
          return Effect.fail(new ServerAlreadyRunning({ dataDir, pid: holder.pid, port: holder.port }))
        }
        fs.rmSync(file, { force: true })
      }
    }
    throw new Error(`Couldn't take ${file}`)
  })

/** Holds the lock for the layer's lifetime and removes it on release. */
export const layer = (options: { readonly dataDir: string; readonly port: number }) =>
  Layer.effect(ServerLock, Effect.gen(function* () {
    const dataDir = path.resolve(options.dataDir)
    const file = lockPath(dataDir)
    yield* Effect.acquireRelease(
      tryAcquire(dataDir, file, options.port),
      () => Effect.sync(() => {
        held.delete(file)
        if (readLock(file)?.pid === process.pid) fs.rmSync(file, { force: true })
      }),
    )
    return ServerLock.of({
      dataDir,
      dbPath: path.join(dataDir, DB_FILE),
      recordPort: (port) => Effect.sync(() => fs.writeFileSync(file, lockText(port))),
    })
  }).pipe(Effect.withSpan("ServerLock.acquire")))
