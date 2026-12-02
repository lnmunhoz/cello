// Where Cello's server keeps its files and where it listens by default, written once. The server (which creates
// the lock), `cello start` and the background service (which read the defaults) and the desktop app (which reads
// the lock and the database to find a board) all use these, so they can't drift apart (CEL-18, after CEL-14 copied
// them into the desktop app). packages/host/src/serverLock.test.ts pins every value.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { field, isNumber, isString } from "./field.ts"

type Env = Readonly<Record<string, string | undefined>>

/** The port `cello start` listens on without CELLO_PORT. */
export const DEFAULT_PORT = 4747
/** The lock a running server keeps in its data folder: its pid, port and machine. One server per data folder. */
export const LOCK_FILE = "server.lock"
/** The database a board keeps in its data folder: a folder with it is a board. */
export const DB_FILE = "cello.db"

/** The port a server listens on and the CLI calls: CELLO_PORT, else 4747 (an empty one counts as not set). */
export const portOf = (env: Env): number => Number(env.CELLO_PORT || DEFAULT_PORT)

/** The home folder: HOME, else the system's (an empty HOME counts as not set). */
export const homeOf = (env: Env): string => env.HOME || os.homedir()

/** The data folder `cello start` serves without CELLO_DATA_DIR, under the home folder. */
export const defaultDataDir = (home: string): string => path.join(home, ".cello")

/** Where the server's lock file is, inside its data folder. */
export const lockPath = (dataDir: string): string => path.join(dataDir, LOCK_FILE)

/** The address the server listens on unless told otherwise. */
export const LOOPBACK_HOST = "127.0.0.1"

/** The host names a page on this machine reaches the server by (its Host and Origin). */
export const LOOPBACK_NAMES: ReadonlyArray<string> = [LOOPBACK_HOST, "localhost"]

/** An address only this machine can reach: 127.0.0.0/8, ::1 or localhost. */
export const isLoopback = (host: string): boolean =>
  LOOPBACK_NAMES.includes(host.toLowerCase()) || /^127(\.\d{1,3}){3}$/.test(host) || host === "::1" || host === "[::1]"

/** Where a running server answers: it only listens on the loopback address. */
export const serverUrl = (port: number): string => `http://${LOOPBACK_HOST}:${port}`

export interface LockInfo {
  readonly pid: number
  /** 0 until the server records the port it bound. */
  readonly port: number
  /** The machine (os.hostname(), a container's own in Docker) whose pid it is; left out by Cello before CEL-237. */
  readonly host?: string
}

/** The pid, port and host in a lock file's text; null when there is no numeric pid or the text can't be read. */
export const parseLock = (text: string): LockInfo | null => {
  try {
    const info: unknown = JSON.parse(text)
    const pid = field(info, "pid", isNumber)
    const port = field(info, "port", isNumber)
    const host = field(info, "host", isString)
    if (pid === undefined) return null
    return { pid, port: port ?? 0, ...(host === undefined ? {} : { host }) }
  } catch {
    return null
  }
}

/** The pid and port in the lock file at `file`; null when it's missing or names no pid. */
export const readLock = (file: string): LockInfo | null => {
  try {
    return parseLock(fs.readFileSync(file, "utf8"))
  } catch {
    return null
  }
}
