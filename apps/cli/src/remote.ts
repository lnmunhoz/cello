// `cello remote` (CEL-237): saves, clears and shows the board on another machine (the box) that every command
// then talks to, and how the CLI trusts its certificate. The rules for which board a run uses are
// @cello/host/endpoint's; this file writes the setting.
import * as fs from "node:fs"
import * as path from "node:path"
import * as tls from "node:tls"
import type * as Socket from "effect/socket/Socket"
import { type ConfigFile, configPath, type Endpoint, EndpointError, parseBoardUrl, readConfigFile, remoteEndpoint } from "@cello/host/endpoint"
import { shortCommit } from "@cello/release/build"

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
  write: (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    // A fresh file made with mode 600, renamed over the old one, so the token is never readable by others.
    const temp = `${file}.${process.pid}.tmp`
    fs.rmSync(temp, { force: true })
    fs.writeFileSync(temp, text, { mode: 0o600, flag: "wx" })
    fs.renameSync(temp, file)
  },
  remove: (file) => {
    if (!fs.existsSync(file)) return false
    fs.rmSync(file)
    return true
  },
}

/** Saves the board's address and token; throws an EndpointError for an address or token it can't use. */
export const saveRemote = (home: string, rawUrl: string, rawToken: string, files: RemoteFiles) => {
  const url = parseBoardUrl(rawUrl)
  if (url === null) throw new EndpointError("Give the board's address with http:// or https://, like https://cello.box.")
  const token = rawToken.trim()
  if (token === "") throw new EndpointError("No token on stdin. Pipe it in: `cello remote set https://cello.box < token.txt`.")
  const file = configPath(home)
  files.write(file, `${JSON.stringify({ url, token }, null, 2)}\n`)
  return { file, endpoint: remoteEndpoint(url, token) }
}

/** Deletes the setting, so commands use this Mac's server again; false when there was none. */
export const clearRemote = (home: string, files: RemoteFiles): boolean => files.remove(configPath(home))

interface Build {
  readonly version: string
  readonly commit: string | null
}

const buildText = (build: Build) => `Cello ${build.version} (build ${shortCommit(build.commit)})`

/** `cello remote status`: the board, where that setting came from (null: none), its build or why it can't be reached, and this CLI's. */
export const remoteStatusText = (status: {
  readonly endpoint: Endpoint
  readonly source: string | null
  readonly server: Build | string
  readonly cli: Build
}): string =>
  [
    `Board     ${status.endpoint.httpUrl} (${status.source === null ? "this Mac; no remote set" : `from ${status.source}`})`,
    `Server    ${typeof status.server === "string" ? status.server : buildText(status.server)}`,
    `This CLI  ${buildText(status.cli)}`,
  ].join("\n")

/** The TLS options for talking to a board: what `fetch` takes as `tls`, and Bun's WebSocket too. */
export interface BoardTls {
  readonly ca: ReadonlyArray<string>
}

/**
 * An https board is trusted by this machine's certificate store (the macOS keychain), not only Bun's bundled
 * roots: the box's Caddy signs with its own CA, which the Mac trusts, and agents' shells don't set
 * NODE_EXTRA_CA_CERTS. Undefined (Bun's defaults) for http and for the local server.
 */
export const tlsFor = (endpoint: Endpoint, systemCa: () => ReadonlyArray<string> = () => tls.getCACertificates("system")): BoardTls | undefined =>
  endpoint.kind === "remote" && endpoint.httpUrl.startsWith("https:") ? { ca: systemCa() } : undefined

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
