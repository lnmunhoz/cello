import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { X509Certificate } from "node:crypto"
import { parseCa } from "@cello/host/boardCa"
import { BOX_UPDATE_COMMANDS, type ConfigFile, configPath, localEndpoint, remoteEndpoint, resolveEndpoint } from "@cello/host/endpoint"
import { TEST_INTERMEDIATE, TEST_OTHER_ROOT, TEST_ROOT } from "@cello/host/testing/tls"
import { describe, expect, it } from "vitest"
import { boxVersionVerdict, clearRemote, diskFiles, parseRemote, pinnedRootFor, type RemoteFiles, remoteStatusText, saveRemote, tlsFor, webSocketWithTls } from "./remote.ts"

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
    saveRemote(HOME, parseRemote("http://127.0.0.1:8080", "t"), io)
    expect(JSON.parse(files.get(CONFIG)!.text)).toEqual({ url: "http://127.0.0.1:8080", token: "t" })
  })

  it("refuses an address that isn't https (or http on this machine), and an empty or malformed token", () => {
    const address = "Give the board's address: an https address, like https://cello.box (http only for this machine)."
    expect(() => parseRemote("cello.box", "t")).toThrow(address)
    // The token would cross the network in the clear.
    expect(() => parseRemote("http://cello.box", "t")).toThrow(address)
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
    expect(await pinnedRootFor("http://127.0.0.1:8080", undefined, noSystem)).toBeUndefined()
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
      "Pinned    nothing; trusts the roots added on this Mac",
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
  // TEST_OTHER_ROOT stands for a public CA: it's in Bun's bundled set as well as the system's.
  const stores = () => ({ system: [TEST_ROOT, TEST_OTHER_ROOT], bundled: [TEST_OTHER_ROOT] })

  it("trusts only the pinned root for a board that has one, never the system store", () => {
    const noSystem = () => {
      throw new Error("read the system store")
    }
    expect(tlsFor(remoteEndpoint("https://cello.box", "t", PINNED), noSystem)).toEqual({ ca: [PINNED] })
  })

  // cello.box is a real public name: off the tailnet whoever owns it could hold a public certificate.
  it("trusts only roots added on this machine for an https board with none pinned (CELLO_URL), never a public CA", () => {
    expect(tlsFor(remoteEndpoint("https://cello.box", "t"), stores)).toEqual({ ca: [PINNED] })
  })

  // Bun takes an empty `ca` as no `ca` at all, its public roots.
  it("refuses an unpinned https board when this machine added no root of its own", () => {
    expect(() => tlsFor(remoteEndpoint("https://cello.box", "t"), () => ({ system: [TEST_OTHER_ROOT], bundled: [TEST_OTHER_ROOT] }))).toThrow(
      "No root CA added on this Mac can vouch for https://cello.box: pin its root with `cello remote set`, or name it with CELLO_CA.",
    )
  })

  it("leaves Bun's defaults alone for an http board and for the local server", () => {
    expect(tlsFor(remoteEndpoint("http://127.0.0.1:4748", "t"), stores)).toBeUndefined()
    expect(tlsFor(localEndpoint(4747), stores)).toBeUndefined()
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

describe("boxVersionVerdict", () => {
  const update = "`cd ~/cello-docker && git -C src pull && CELLO_BUILD_COMMIT=$(git -C src rev-parse --short HEAD) docker compose build && docker compose up -d`"

  it("is nothing for a box as new as this cello or newer", () => {
    expect(boxVersionVerdict("0.6.0", "0.6.0")).toBeNull()
    expect(boxVersionVerdict("0.7.0", "0.6.3")).toBeNull()
  })

  // A patch adds no fields an older box would drop; a minor may.
  it("only warns for a box an older patch of the same minor", () => {
    expect(boxVersionVerdict("0.6.0", "0.6.2")).toEqual({
      warn: `Warning: the box runs 0.6.0, this cello is 0.6.2. Update the box when you can: on the box ${update}.`,
    })
    expect(boxVersionVerdict("0.6.0-beta.1", "0.6.0")).toMatchObject({ warn: expect.stringContaining("the box runs 0.6.0-beta.1") })
  })

  it("refuses a box an older minor or major, or one whose version doesn't parse, with the box's update commands", () => {
    const refusal = (box: string, cli: string) =>
      `The box runs ${box}, this cello is ${cli}. Update the box first: \`cello backup\`, then on the box ${update}.`
    expect(boxVersionVerdict("0.5.9", "0.6.0")).toEqual({ refuse: refusal("0.5.9", "0.6.0") })
    expect(boxVersionVerdict("0.9.0", "1.0.0")).toEqual({ refuse: refusal("0.9.0", "1.0.0") })
    expect(boxVersionVerdict("dev", "0.6.0")).toEqual({ refuse: refusal("dev", "0.6.0") })
    expect(update).toBe(`\`${BOX_UPDATE_COMMANDS.join(" && ")}\``)
  })
})
