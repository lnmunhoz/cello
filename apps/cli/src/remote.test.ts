import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { X509Certificate } from "node:crypto"
import { parseCa } from "@cello/host/boardCa"
import { type ConfigFile, configPath, localEndpoint, remoteEndpoint, resolveEndpoint } from "@cello/host/endpoint"
import { TEST_INTERMEDIATE, TEST_ROOT } from "@cello/host/testing/tls"
import { describe, expect, it } from "vitest"
import { clearRemote, diskFiles, parseRemote, pinnedRootFor, type RemoteFiles, remoteStatusText, saveRemote, tlsFor, webSocketWithTls } from "./remote.ts"

const PINNED = parseCa(TEST_ROOT)!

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

describe("parseRemote and saveRemote (cello remote set)", () => {
  it("saves the address, the token and the pinned root, which then name the board", () => {
    const { files, io } = memory()
    const remote = { ...parseRemote("https://cello.box/", "  secret-token\n"), ca: PINNED }
    expect(saveRemote(HOME, remote, io)).toEqual({ file: CONFIG, endpoint: remoteEndpoint("https://cello.box", "secret-token", PINNED) })
    expect(JSON.parse(files.get(CONFIG)!.text)).toEqual({ url: "https://cello.box", token: "secret-token", ca: PINNED })
    expect(resolveEndpoint({ HOME }, io.read)).toEqual(remoteEndpoint("https://cello.box", "secret-token", PINNED))
    saveRemote(HOME, parseRemote("http://cello.box:8080", "t"), io)
    expect(JSON.parse(files.get(CONFIG)!.text)).toEqual({ url: "http://cello.box:8080", token: "t" })
  })

  it("refuses an address that isn't http or https, and an empty or malformed token", () => {
    expect(() => parseRemote("cello.box", "t")).toThrow("Give the board's address with http:// or https://, like https://cello.box.")
    expect(() => parseRemote("https://cello.box", " \n")).toThrow("No token on stdin")
    for (const bad of ["two words\n", "bell\u0007\n", "tökén\n", "a,b"]) {
      expect(() => parseRemote("https://cello.box", bad)).toThrow(
        "The token on stdin has a character a token can't have: a space, a control or non-ASCII character, a quote, a comma, a semicolon or a backslash.",
      )
    }
    expect(() => parseRemote("https://cello.box/board", "t")).toThrow("Give the board's address")
  })
})

describe("pinnedRootFor", () => {
  const noSystem = () => {
    throw new Error("read the system store")
  }

  it("is the --ca root when given, nothing for http, and refuses a --ca that isn't one root CA", async () => {
    expect(await pinnedRootFor("https://cello.box", TEST_ROOT, noSystem)).toBe(PINNED)
    expect(await pinnedRootFor("http://cello.box:8080", undefined, noSystem)).toBeUndefined()
    await expect(pinnedRootFor("https://cello.box", "junk", noSystem)).rejects.toThrow("--ca must hold exactly one certificate, the root CA; this file has 0.")
    await expect(pinnedRootFor("https://cello.box", TEST_INTERMEDIATE, noSystem)).rejects.toThrow("--ca must be a root CA (self-signed, CA:TRUE)")
  })
})

describe("clearRemote (cello remote clear)", () => {
  it("deletes the file, so the board is this Mac's again, and says when there was none", () => {
    const { io } = memory()
    saveRemote(HOME, { url: "https://cello.box", token: "t", ca: PINNED }, io)
    expect(clearRemote(HOME, io)).toBe(true)
    expect(resolveEndpoint({ HOME }, io.read)).toEqual(localEndpoint(4747))
    expect(clearRemote(HOME, io)).toBe(false)
  })
})

describe("remoteStatusText (cello remote status)", () => {
  const cli = { version: "0.8.0", commit: "c602f25aaaa" }

  it("names a remote board, where the setting came from, its version and this CLI's", () => {
    const root = new X509Certificate(TEST_ROOT)
    expect(remoteStatusText({ endpoint: remoteEndpoint("https://cello.box", "t", PINNED), source: CONFIG, server: { version: "0.8.0", commit: "9afd602bbbb" }, cli })).toBe([
      `Board     https://cello.box (from ${CONFIG})`,
      `Pinned    CN=Cello Test Root (SHA-256 ${root.fingerprint256})`,
      "Server    Cello 0.8.0 (build 9afd602)",
      "This CLI  Cello 0.8.0 (build c602f25)",
    ].join("\n"))
    expect(remoteStatusText({ endpoint: remoteEndpoint("https://other.box", "t"), source: "CELLO_URL", server: "down", cli })).toBe([
      "Board     https://other.box (from CELLO_URL)",
      "Pinned    nothing; trusts this Mac's certificates",
      "Server    down",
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

  it("trusts only the pinned root for a board that has one, never the system store", () => {
    const noSystem = () => {
      throw new Error("read the system store")
    }
    expect(tlsFor(remoteEndpoint("https://cello.box", "t", PINNED), noSystem)).toEqual({ ca: [PINNED] })
  })

  it("trusts this machine's certificate store for an https board with none pinned (CELLO_URL)", () => {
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
