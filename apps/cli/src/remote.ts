// `cello remote` (CEL-237): saves, clears and shows the board on another machine (the box) that every command
// then talks to, and how the CLI trusts its certificate: the root `remote set` pinned, else the system store. The rules for which board a run uses are
// @cello/host/endpoint's; this file writes the setting.
import * as fs from "node:fs"
import * as tls from "node:tls"
import type * as Socket from "effect/socket/Socket"
import { type CaStores, describeCa, findBoardRoot, parseRootCa } from "@cello/host/boardCa"
import { type ConfigFile, configPath, type Endpoint, EndpointError, parseBoardUrl, readConfigFile, remoteEndpoint } from "@cello/host/endpoint"
import { isTokenText, TOKEN_CHARACTERS } from "@cello/host/token"
import { shortCommit } from "@cello/release/build"
import { writeFileAtomically } from "./atomicWrite.ts"

/** How `cello remote` reads, writes and deletes the config file; tests pass files in memory. */
export interface RemoteFiles {
  readonly read: (file: string) => ConfigFile | undefined
  /** Writes `text` so only its owner can read it (mode 600), making the folder. */
  readonly write: (file: string, text: string) => void
  /** Deletes the file; false when there was none. */
  readonly remove: (file: string) => boolean
}

export const diskFiles: RemoteFiles = {
  read: readConfigFile,
  write: (file, text) => void writeFileAtomically(file, text, { backup: false, mode: 0o600 }),
  remove: (file) => {
    if (!fs.existsSync(file)) return false
    fs.rmSync(file)
    return true
  },
}

type SystemCa = () => ReadonlyArray<string>
const systemStore: SystemCa = () => tls.getCACertificates("system")
const caStores = (): CaStores => ({ system: tls.getCACertificates("system"), bundled: tls.getCACertificates("bundled") })

/** The address and token `cello remote set` was given; throws an EndpointError for one it can't use. */
export const parseRemote = (rawUrl: string, rawToken: string): { readonly url: string; readonly token: string } => {
  const url = parseBoardUrl(rawUrl)
  if (url === null) throw new EndpointError("Give the board's address with http:// or https://, like https://cello.box.")
  const token = rawToken.trim()
  if (token === "") throw new EndpointError("No token on stdin. Pipe it in: `cello remote set https://cello.box < token.txt`.")
  if (!isTokenText(token)) throw new EndpointError(`The token on stdin has a character a token can't have: ${TOKEN_CHARACTERS}.`)
  return { url, token }
}

/**
 * The root CA to pin for the board at `url`: the one given with --ca, else the root added on this machine that
 * signed the board's chain (findBoardRoot: never a public CA); nothing for plain http.
 */
export const pinnedRootFor = async (url: string, given: string | undefined, stores: () => CaStores = caStores): Promise<string | undefined> => {
  if (!url.startsWith("https:")) return undefined
  if (given === undefined) return findBoardRoot(url, stores())
  const parsed = parseRootCa(given)
  if ("problem" in parsed) throw new EndpointError(parsed.problem)
  return parsed.ca
}

/** Saves the board's address, token and pinned root, so only its owner can read them; returns the file and the board. */
export const saveRemote = (home: string, remote: { readonly url: string; readonly token: string; readonly ca?: string | undefined }, files: RemoteFiles) => {
  const file = configPath(home)
  const { url, token, ca } = remote
  files.write(file, `${JSON.stringify({ url, token, ...(ca === undefined ? {} : { ca }) }, null, 2)}\n`)
  return { file, endpoint: remoteEndpoint(url, token, ca) }
}

/** Deletes the setting, so commands use this Mac's server again; false when there was none. */
export const clearRemote = (home: string, files: RemoteFiles): boolean => files.remove(configPath(home))

interface Build {
  readonly version: string
  readonly commit: string | null
}

const buildText = (build: Build) => `Cello ${build.version} (build ${shortCommit(build.commit)})`

const pinnedLine = (endpoint: Endpoint): ReadonlyArray<string> =>
  endpoint.kind !== "remote" || !endpoint.httpUrl.startsWith("https:")
    ? []
    : [`Pinned    ${endpoint.ca === undefined ? "nothing; trusts this Mac's certificates" : describeCa(endpoint.ca)}`]

/** `cello remote status`: the board, its pinned root, where that setting came from (null: none), its build or why it can't be reached, and this CLI's. */
export const remoteStatusText = (status: {
  readonly endpoint: Endpoint
  readonly source: string | null
  readonly server: Build | string
  readonly cli: Build
}): string =>
  [
    `Board     ${status.endpoint.httpUrl} (${status.source === null ? "this Mac; no remote set" : `from ${status.source}`})`,
    ...pinnedLine(status.endpoint),
    `Server    ${typeof status.server === "string" ? status.server : buildText(status.server)}`,
    `This CLI  ${buildText(status.cli)}`,
  ].join("\n")

/** The TLS options for talking to a board: what `fetch` takes as `tls`, and Bun's WebSocket too. */
export interface BoardTls {
  readonly ca: ReadonlyArray<string>
}

/**
 * An https board with a pinned root is trusted only by that root, never the system store: cello.box is a real
 * public name, and off the tailnet another server could answer to it. One with none pinned (CELLO_URL) is
 * trusted by this machine's store (the macOS keychain), not only Bun's bundled roots, so Caddy's CA works
 * without NODE_EXTRA_CA_CERTS. Undefined (Bun's defaults) for http and for the local server.
 */
export const tlsFor = (endpoint: Endpoint, systemCa: SystemCa = systemStore): BoardTls | undefined =>
  endpoint.kind === "remote" && endpoint.httpUrl.startsWith("https:")
    ? { ca: endpoint.ca === undefined ? systemCa() : [endpoint.ca] }
    : undefined

/**
 * A Socket.WebSocketConstructor that adds `tls` to Bun's WebSocket. @effect/platform-bun's own passes only
 * the protocols and headers.
 */
export const webSocketWithTls = (boardTls: BoardTls, Ctor: typeof globalThis.WebSocket = globalThis.WebSocket) =>
  (url: string, options?: Socket.WebSocketConstructorOptions): globalThis.WebSocket => {
    const init = options === undefined || typeof options === "string" || Array.isArray(options)
      ? { protocols: typeof options === "string" ? [options] : options }
      : { protocols: typeof options.protocols === "string" ? [options.protocols] : options.protocols, headers: options.headers }
    // Bun takes headers and tls here; bun-types picks the DOM overload, which hides them.
    return new (Ctor as unknown as new(url: string, init: object) => globalThis.WebSocket)(url, { ...init, tls: boardTls })
  }
