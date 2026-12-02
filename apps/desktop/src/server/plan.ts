// Which Cello server the app uses, decided from what a launch finds. Pure, so it's tested without
// processes; sidecar.ts gathers the facts and carries the plan out.
//
// The rule (SPEC "Desktop app"): one server per data folder. The server writes `server.lock` with
// its pid and port before opening the database (@cello/host/serverLock), so the app
// never starts a second one against a folder a live server holds; it joins that server instead.
import * as path from "node:path"
import { type ConfigFile, type Endpoint, EndpointError, resolveEndpoint, withoutRemoteEnv } from "@cello/host/endpoint"
import { parsePlist } from "@cello/host/launchAgent"
import { type LockInfo, serverUrl } from "@cello/host/serverLock"
import { SERVER_NETWORK_ENV } from "@cello/server/server/listen"

type Env = Readonly<Record<string, string | undefined>>

/** A board on another machine (CEL-237): its address, token and pinned root, as @cello/host/endpoint resolves it. */
export type RemoteBoard = Extract<Endpoint, { readonly kind: "remote" }>


/**
 * The board the app opens. `remote`: ~/.config/cello/config.json names a board on another machine (`cello remote
 * set`), so the app starts no server, takes no lock and leaves the background service alone. `local`: the app's own
 * server, as sidecar.ts finds or starts it. `problem`: the file is there but can't be used; the app says so rather
 * than open a local board, which would quietly split the data. The file is the only setting: CELLO_URL, CELLO_TOKEN
 * and CELLO_CA in the app's environment are ignored, and CELLO_PORT or CELLO_DATA_DIR keep it local (dev, e2e).
 */
export type BoardPlan = { readonly kind: "local" } | RemoteBoard | { readonly kind: "problem"; readonly message: string }

export const planBoard = (env: Env, readFile: (path: string) => ConfigFile | undefined): BoardPlan => {
  try {
    const endpoint = resolveEndpoint(withoutRemoteEnv(env), readFile)
    return endpoint.kind === "remote" ? endpoint : { kind: "local" }
  } catch (error) {
    if (error instanceof EndpointError) return { kind: "problem", message: error.message }
    throw error
  }
}

/** The environment for a `cello` the app runs for its own board: its board stays this Mac's, on loopback. */
export const sidecarEnv = (env: Env): Env => withoutRemoteEnv(env, SERVER_NETWORK_ENV)

/**
 * The environment for `cello chat serve` (CEL-153): this Mac's board by the port its server answers on (`url`) and its
 * folder, as the sidecar starts it; for a board on another machine (null) none, so the child reads
 * ~/.config/cello/config.json like every `cello`.
 */
export const chatEnv = (env: Env, local: { readonly url: string; readonly dataDir: string } | null, chatDir: string) => ({
  ...sidecarEnv(env),
  ...(local ? { CELLO_PORT: new URL(local.url).port, CELLO_DATA_DIR: local.dataDir } : {}),
  CELLO_CHAT_DIR: chatDir,
})

/** What a launch finds: does CELLO_PORT answer, and who holds the data folder's server lock. */
export interface ServerSurvey {
  readonly port: number
  readonly portAnswers: boolean
  /** `alive`: the pid still runs. `answers`: something answers on the lock's port. */
  readonly lock: (LockInfo & { readonly alive: boolean; readonly answers: boolean }) | null
  /** A background service is installed for this data folder (CEL-81, `cello service install`). */
  readonly service: boolean
  /**
   * The board is the default one, ~/.cello on 4747 (CEL-149): only then does a server on the port count as this
   * board's without the folder's lock pointing at it, as it always has (a terminal's `cello start`).
   */
  readonly defaultBoard: boolean
}

export type ServerPlan =
  | { readonly kind: "join"; readonly url: string }
  | { readonly kind: "wait"; readonly url: string; readonly pid: number }
  | { readonly kind: "service"; readonly url: string }
  | { readonly kind: "start" }
  /** Something answers on the port, but this folder holds no live lock for it: another board's server, or another program. */
  | { readonly kind: "taken"; readonly port: number }

/** Why the app won't use a port: what Settings → Board and the launch dialog say. */
export const takenPortMessage = (port: number): string =>
  `Port ${port} is already used by another Cello board or another program; pick another port for this board.`

/**
 * Joins only this folder's own server: the live lock's, on its port. A port that answers without that lock
 * belongs to another board (Settings → Board pointed a new folder at 4747) or another program, so the app
 * never shows that board under this folder's name (CEL-149); the default board keeps joining it.
 */
export const planServer = (survey: ServerSurvey): ServerPlan => {
  const holder = survey.lock?.alive ? survey.lock : null
  if (holder && holder.port > 0 && holder.answers) return { kind: "join", url: serverUrl(holder.port) }
  // The holder hasn't recorded its port yet: what answers on the port is it.
  if (holder && holder.port === 0 && survey.portAnswers) return { kind: "join", url: serverUrl(survey.port) }
  if (holder) return { kind: "wait", url: serverUrl(holder.port > 0 ? holder.port : survey.port), pid: holder.pid }
  if (survey.portAnswers) return survey.defaultBoard ? { kind: "join", url: serverUrl(survey.port) } : { kind: "taken", port: survey.port }
  // With the service installed, a server of the app's own would hold the folder and keep the service out.
  if (survey.service) return { kind: "service", url: serverUrl(survey.port) }
  return { kind: "start" }
}

/** `cello start` prints "Cello is running at http://127.0.0.1:<port> (data in …)" once it listens. */
export const parseBanner = (output: string): string | null =>
  /Cello is running at (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1] ?? null

/** `cello start` refuses a data folder another live server holds (ServerAlreadyRunning). */
export const isAlreadyRunning = (stderr: string): boolean => stderr.includes("Cello is already running for")

/** `cello start` refuses a board a newer Cello migrated (BoardTooNew, CEL-149): the app says it can't open it. */
export const isBoardTooNew = (stderr: string): boolean => stderr.includes("was opened by a newer Cello")

/** The `cello` binary to start: CELLO_BIN, else the one bundled in the app, else the repo's build. */
export const celloCommand = (options: {
  readonly env: Env
  readonly isPackaged: boolean
  readonly resourcesPath: string
  readonly repoRoot: string
  readonly exists: (file: string) => boolean
}): string | null => {
  if (options.env.CELLO_BIN) return options.env.CELLO_BIN
  if (options.isPackaged) return path.join(options.resourcesPath, "cello")
  const built = path.join(options.repoRoot, "apps/cli/dist/cello")
  return options.exists(built) ? built : null
}

/** Whether an installed plist (its text, null when there's none) is the background service for `dataDir`. */
export const serviceFor = (plist: string | null, dataDir: string): boolean => {
  const installed = plist === null ? null : parsePlist(plist)
  return typeof installed?.dataDir === "string" && path.resolve(installed.dataDir) === path.resolve(dataDir)
}

/**
 * The `cello` that installs the background service from the quit question: the one Lucas runs (CELLO_BIN,
 * else `cello` in CELLO_BIN_DIR or ~/.local/bin, which links to the repo build), else the app's own. The
 * service runs whichever binary installs it.
 */
export const serviceInstaller = (options: {
  readonly env: Env
  readonly exists: (file: string) => boolean
  readonly fallback: string | null
}): string | null => {
  if (options.env.CELLO_BIN) return options.env.CELLO_BIN
  const linked = path.join(options.env.CELLO_BIN_DIR || path.join(options.env.HOME ?? "", ".local/bin"), "cello")
  return options.exists(linked) ? linked : options.fallback
}
