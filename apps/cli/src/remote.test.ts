import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { type ConfigFile, configPath, localEndpoint, remoteEndpoint, resolveEndpoint } from "@cello/host/endpoint"
import { describe, expect, it } from "vitest"
import { clearRemote, diskFiles, type RemoteFiles, remoteStatusText, saveRemote, tlsFor, webSocketWithTls } from "./remote.ts"

const HOME = "/Users/lucas"
const CONFIG = configPath(HOME)

/** Files in memory: what `cello remote` writes and deletes, without touching the disk. */
const memory = (initial: Record<string, ConfigFile> = {}) => {
  const files = new Map(Object.entries(initial))
  const io: RemoteFiles = {
    read: (file) => files.get(file),
    write: (file, text) => void files.set(file, { text, mode: 0o100600 }),
    remove: (file) => files.delete(file),
  }
  return { files, io }
}

describe("saveRemote (cello remote set)", () => {
  it("saves the address and the token, which then name the board", () => {
    const { files, io } = memory()
    expect(saveRemote(HOME, "https://cello.box/", "  secret-token\n", io)).toEqual({ file: CONFIG, endpoint: remoteEndpoint("https://cello.box", "secret-token") })
    expect(JSON.parse(files.get(CONFIG)!.text)).toEqual({ url: "https://cello.box", token: "secret-token" })
    expect(resolveEndpoint({ HOME }, io.read)).toEqual(remoteEndpoint("https://cello.box", "secret-token"))
  })

  it("refuses an address that isn't http or https, and an empty token, and saves nothing", () => {
    const { files, io } = memory()
    expect(() => saveRemote(HOME, "cello.box", "t", io)).toThrow("Give the board's address with http:// or https://, like https://cello.box.")
    expect(() => saveRemote(HOME, "https://cello.box", " \n", io)).toThrow("No token on stdin")
    for (const bad of ["two words\n", "bell\u0007\n", "tökén\n", "a,b"]) {
      expect(() => saveRemote(HOME, "https://cello.box", bad, io)).toThrow(
        "The token on stdin has a character a token can't have: a space, a control or non-ASCII character, a quote, a comma, a semicolon or a backslash.",
      )
    }
    expect(() => saveRemote(HOME, "https://cello.box/board", "t", io)).toThrow("Give the board's address")
    expect(files.size).toBe(0)
  })
})

describe("clearRemote (cello remote clear)", () => {
  it("deletes the file, so the board is this Mac's again, and says when there was none", () => {
    const { io } = memory()
    saveRemote(HOME, "https://cello.box", "t", io)
    expect(clearRemote(HOME, io)).toBe(true)
    expect(resolveEndpoint({ HOME }, io.read)).toEqual(localEndpoint(4747))
    expect(clearRemote(HOME, io)).toBe(false)
  })
})

describe("remoteStatusText (cello remote status)", () => {
  const cli = { version: "0.8.0", commit: "c602f25aaaa" }

  it("names a remote board, where the setting came from, its version and this CLI's", () => {
    expect(remoteStatusText({ endpoint: remoteEndpoint("https://cello.box", "t"), source: CONFIG, server: { version: "0.8.0", commit: "9afd602bbbb" }, cli })).toBe([
      `Board     https://cello.box (from ${CONFIG})`,
      "Server    Cello 0.8.0 (build 9afd602)",
      "This CLI  Cello 0.8.0 (build c602f25)",
    ].join("\n"))
  })

  it("says the board is this Mac's when nothing is set, and why a server can't be reached", () => {
    expect(remoteStatusText({ endpoint: localEndpoint(4747), source: null, server: "Cello isn't running", cli: { version: "0.8.0", commit: null } })).toBe([
      "Board     http://127.0.0.1:4747 (this Mac; no remote set)",
      "Server    Cello isn't running",
      "This CLI  Cello 0.8.0 (build dev)",
    ].join("\n"))
  })
})

describe("diskFiles", () => {
  it("writes the file only its owner can read, making the folder, and replaces a looser one", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cello-remote-"))
    const file = configPath(home)
    diskFiles.write(file, "{}")
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    fs.chmodSync(file, 0o644)
    diskFiles.write(file, "{\"url\":\"https://cello.box\"}")
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(diskFiles.read(file)?.text).toBe("{\"url\":\"https://cello.box\"}")
    expect(fs.readdirSync(path.dirname(file))).toEqual(["config.json"])
    expect(diskFiles.remove(file)).toBe(true)
    expect(diskFiles.remove(file)).toBe(false)
  })
})

describe("tlsFor", () => {
  const systemCa = () => ["-----BEGIN CERTIFICATE-----\nCaddy\n-----END CERTIFICATE-----"]

  it("trusts this machine's certificate store for an https board, so Caddy's internal CA works without NODE_EXTRA_CA_CERTS", () => {
    expect(tlsFor(remoteEndpoint("https://cello.box", "t"), systemCa)).toEqual({ ca: systemCa() })
  })

  it("leaves Bun's defaults alone for an http board and for the local server", () => {
    expect(tlsFor(remoteEndpoint("http://127.0.0.1:4748", "t"), systemCa)).toBeUndefined()
    expect(tlsFor(localEndpoint(4747), systemCa)).toBeUndefined()
  })
})

describe("webSocketWithTls", () => {
  it("passes the handshake headers, the protocols and the CA to Bun's WebSocket", () => {
    const made: Array<[string, unknown]> = []
    class Fake {
      constructor(url: string, options: unknown) {
        made.push([url, options])
      }
    }
    const make = webSocketWithTls({ ca: ["root"] }, Fake as never)
    make("wss://cello.box/rpc", { headers: { authorization: "Bearer t" }, protocols: "json" })
    make("wss://cello.box/rpc", ["a", "b"])
    make("wss://cello.box/rpc")
    expect(made).toEqual([
      ["wss://cello.box/rpc", { protocols: ["json"], headers: { authorization: "Bearer t" }, tls: { ca: ["root"] } }],
      ["wss://cello.box/rpc", { protocols: ["a", "b"], tls: { ca: ["root"] } }],
      ["wss://cello.box/rpc", { protocols: undefined, tls: { ca: ["root"] } }],
    ])
  })
})
