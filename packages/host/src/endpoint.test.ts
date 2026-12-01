import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { parseCa } from "./boardCa.ts"
import { configPath, type ConfigFile, EndpointError, localEndpoint, parseBoardUrl, readConfigFile, resolveEndpoint } from "./endpoint.ts"
import { TEST_OTHER_ROOT, TEST_ROOT } from "./testing/tls.ts"

const HOME = "/Users/lucas"
const CONFIG = "/Users/lucas/.config/cello/config.json"
const saved = (value: unknown, mode = 0o100600): Record<string, ConfigFile> => ({
  [CONFIG]: { text: typeof value === "string" ? value : JSON.stringify(value), mode },
})
/** A reader over `files`; it never touches the disk, so no test reads the real ~/.config/cello. */
const reader = (files: Record<string, ConfigFile> = {}) => (file: string) => files[file]
const box = saved({ url: "https://cello.box", token: "saved-token", ca: TEST_ROOT })
const PINNED = parseCa(TEST_ROOT)!

describe("resolveEndpoint", () => {
  it("is the local server on 4747 with no setting", () => {
    expect(resolveEndpoint({ HOME }, reader())).toEqual({
      kind: "local",
      port: 4747,
      httpUrl: "http://127.0.0.1:4747",
      wsUrl: "ws://127.0.0.1:4747/rpc",
    })
  })

  it("reads the board's address and token from ~/.config/cello/config.json", () => {
    expect(configPath(HOME)).toBe(CONFIG)
    expect(resolveEndpoint({ HOME }, reader(box))).toEqual({
      kind: "remote",
      httpUrl: "https://cello.box",
      wsUrl: "wss://cello.box/rpc",
      token: "saved-token",
      ca: PINNED,
    })
  })

  it("lets CELLO_URL win over the file, with CELLO_TOKEN, else the file's token for the same origin", () => {
    expect(resolveEndpoint({ HOME, CELLO_URL: "http://127.0.0.1:8080/", CELLO_TOKEN: "env-token" }, reader(box))).toEqual({
      kind: "remote",
      httpUrl: "http://127.0.0.1:8080",
      wsUrl: "ws://127.0.0.1:8080/rpc",
      token: "env-token",
    })
    expect(resolveEndpoint({ HOME, CELLO_URL: "https://cello.box/" }, reader(box))).toMatchObject({ httpUrl: "https://cello.box", token: "saved-token" })
  })

  it("never sends the file's token to another host than the one it was saved for", () => {
    for (const other of ["https://other.box", "http://localhost", "https://cello.box:8443", "https://cello.box.evil.example"]) {
      expect(() => resolveEndpoint({ HOME, CELLO_URL: other }, reader(box))).toThrow("CELLO_URL is set but no token")
    }
  })

  it("fails when CELLO_URL has no token, or isn't a web address", () => {
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "https://cello.box" }, reader())).toThrow("CELLO_URL is set but no token")
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "cello.box", CELLO_TOKEN: "t" }, reader())).toThrow("CELLO_URL must be an https address")
  })

  // The token would cross the network in the clear: http is only for a board on this machine.
  it("refuses an http board on another machine, from CELLO_URL or the file", () => {
    for (const url of ["http://cello.box", "http://100.64.0.1:4747", "http://[fd7a::1]:4747"]) {
      expect(() => resolveEndpoint({ HOME, CELLO_URL: url, CELLO_TOKEN: "t" }, reader())).toThrow("CELLO_URL must be an https address, like https://cello.box (http only for this machine)")
      expect(() => resolveEndpoint({ HOME }, reader(saved({ url, token: "t" })))).toThrow("config.json is not valid: url must be an https address (http only for this machine)")
    }
    for (const url of ["http://127.0.0.1:4748", "http://localhost:4748", "http://[::1]:4748"]) {
      expect(resolveEndpoint({ HOME, CELLO_URL: url, CELLO_TOKEN: "t" }, reader())).toMatchObject({ kind: "remote", httpUrl: url })
    }
  })

  it("ignores the file when CELLO_PORT or CELLO_DATA_DIR is set, so dev servers and tests stay local", () => {
    expect(resolveEndpoint({ HOME, CELLO_PORT: "4748" }, reader(box))).toEqual({
      kind: "local",
      port: 4748,
      httpUrl: "http://127.0.0.1:4748",
      wsUrl: "ws://127.0.0.1:4748/rpc",
    })
    expect(resolveEndpoint({ HOME, CELLO_DATA_DIR: "/tmp/board" }, reader(box))).toMatchObject({ kind: "local", port: 4747 })
    // Nor does it lend CELLO_URL its token then.
    expect(() => resolveEndpoint({ HOME, CELLO_PORT: "0", CELLO_URL: "https://cello.box" }, reader(box))).toThrow("no token")
  })

  it("fails on a file that isn't valid JSON, or lacks the address or the token", () => {
    expect(() => resolveEndpoint({ HOME }, reader(saved("{")))).toThrow("config.json is not valid: not valid JSON")
    // The parser's message can quote the file, token included; the error never does.
    let message = ""
    try {
      resolveEndpoint({ HOME }, reader(saved('{"url":"https://cello.box","token":"s3cret-token" oops}')))
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain("not valid JSON")
    expect(message).not.toContain("s3cret")
    expect(() => resolveEndpoint({ HOME }, reader(saved({ token: "t" })))).toThrow("config.json is not valid: url must be an https address")
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "" })))).toThrow("config.json is not valid: token is missing")
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: " \n" })))).toThrow("config.json is not valid: token is missing")
  })

  it("fails on a file group or others can read", () => {
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "t" }, 0o100644)))).toThrow("config.json must be mode 600")
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "t" }, 0o100640)))).toThrow("config.json must be mode 600")
  })
})

describe("the pinned certificate", () => {
  const caFile = { "/tmp/ca.pem": { text: TEST_OTHER_ROOT, mode: 0o100644 } }

  it("is the file's for its own board, even when CELLO_URL and CELLO_TOKEN name it", () => {
    expect(resolveEndpoint({ HOME, CELLO_URL: "https://cello.box", CELLO_TOKEN: "env-token", CELLO_CA: "/tmp/ca.pem" }, reader({ ...box, ...caFile })))
      .toMatchObject({ token: "env-token", ca: PINNED })
  })

  it("is CELLO_CA for any other CELLO_URL, else none, so the system's certificates apply", () => {
    expect(resolveEndpoint({ HOME, CELLO_URL: "https://other.box", CELLO_TOKEN: "t", CELLO_CA: "/tmp/ca.pem" }, reader({ ...box, ...caFile })))
      .toMatchObject({ httpUrl: "https://other.box", ca: parseCa(TEST_OTHER_ROOT) })
    expect(resolveEndpoint({ HOME, CELLO_URL: "https://other.box", CELLO_TOKEN: "t" }, reader(box))).toMatchObject({ ca: undefined })
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "https://other.box", CELLO_TOKEN: "t", CELLO_CA: "/tmp/nope.pem" }, reader()))
      .toThrow("CELLO_CA must be a PEM certificate file; can't use /tmp/nope.pem.")
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "https://other.box", CELLO_TOKEN: "t", CELLO_CA: "/tmp/ca.pem" }, reader({ "/tmp/ca.pem": { text: "junk", mode: 0 } })))
      .toThrow("CELLO_CA must be a PEM certificate file")
  })

  // CELLO_URL and CELLO_TOKEN name the board on their own; the file is only asked for a pin.
  it("is CELLO_CA, else none, when CELLO_URL and CELLO_TOKEN are set and the file can't be used and pins nothing for that board", () => {
    const env = { HOME, CELLO_URL: "https://other.box", CELLO_TOKEN: "env-token" }
    const broken = [saved("not json"), saved({ url: "https://cello.box", token: "t" }), saved({ url: "https://cello.box", token: "t", ca: TEST_ROOT }, 0o100644)]
    for (const file of broken) {
      expect(resolveEndpoint(env, reader(file))).toMatchObject({ httpUrl: "https://other.box", token: "env-token", ca: undefined })
      expect(resolveEndpoint({ ...env, CELLO_CA: "/tmp/ca.pem" }, reader({ ...file, ...caFile }))).toMatchObject({ ca: parseCa(TEST_OTHER_ROOT) })
    }
    // A saved https setting from before pinning names the board but pins nothing.
    expect(resolveEndpoint({ ...env, CELLO_URL: "https://cello.box" }, reader(broken[1]))).toMatchObject({ httpUrl: "https://cello.box", ca: undefined })
    // Without CELLO_TOKEN the file is needed for the token, so a broken one still fails.
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "https://cello.box" }, reader(saved("not json")))).toThrow("config.json is not valid")
  })

  // Going on without the pin would trust any root added on this Mac for the board the pin was meant for.
  it("fails closed when the file may hold a pin for the CELLO_URL board but can't be used", () => {
    const env = { HOME, CELLO_URL: "https://cello.box", CELLO_TOKEN: "env-token", CELLO_CA: "/tmp/ca.pem" }
    const pinnedButOpen = saved({ url: "https://cello.box", token: "t", ca: TEST_ROOT }, 0o100644)
    expect(() => resolveEndpoint(env, reader({ ...pinnedButOpen, ...caFile }))).toThrow("config.json must be mode 600")
    expect(() => resolveEndpoint(env, reader({ ...saved(`{"url":"https://cello.box","ca":"${"x"}" oops`), ...caFile }))).toThrow("config.json is not valid")
    const unreadable = (file: string) => {
      if (file === CONFIG) throw new EndpointError(`Can't read ${CONFIG} (EACCES).`)
      return caFile[file as keyof typeof caFile]
    }
    expect(() => resolveEndpoint(env, unreadable)).toThrow("Can't read")
  })

  it("must be in a saved https setting: one saved before pinning is refused", () => {
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "t" })))).toThrow(
      "config.json has no pinned certificate for https://cello.box: run `cello remote set` again to pin the board's certificate.",
    )
    expect(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "t", ca: "junk" })))).toThrow(
      "config.json is not valid: ca is not a PEM certificate",
    )
    // Plain http has no certificate to pin.
    expect(resolveEndpoint({ HOME }, reader(saved({ url: "http://127.0.0.1:8080", token: "t" })))).toMatchObject({ httpUrl: "http://127.0.0.1:8080", ca: undefined })
  })
})

describe("tokens", () => {
  it("are trimmed, and a blank one counts as missing", () => {
    expect(resolveEndpoint({ HOME, CELLO_URL: "https://cello.box", CELLO_TOKEN: "  env-token\n" }, reader())).toMatchObject({ token: "env-token" })
    expect(resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: " saved-token\n", ca: TEST_ROOT })))).toMatchObject({ token: "saved-token" })
    // A blank CELLO_TOKEN falls back to the file's, as if it weren't set.
    expect(resolveEndpoint({ HOME, CELLO_URL: "https://cello.box", CELLO_TOKEN: "  " }, reader(box))).toMatchObject({ token: "saved-token" })
    expect(() => resolveEndpoint({ HOME, CELLO_URL: "https://cello.box", CELLO_TOKEN: " \t" }, reader())).toThrow("CELLO_URL is set but no token")
  })

  it("refuse a character a token can't have, without printing the token", () => {
    const messageOf = (run: () => unknown) => {
      try {
        run()
      } catch (error) {
        return (error as Error).message
      }
      return ""
    }
    const fromEnv = messageOf(() => resolveEndpoint({ HOME, CELLO_URL: "https://cello.box", CELLO_TOKEN: "sec ret-tok" }, reader()))
    expect(fromEnv).toBe("CELLO_TOKEN has a character a token can't have: a space, a control or non-ASCII character, a quote, a comma, a semicolon or a backslash.")
    const fromFile = messageOf(() => resolveEndpoint({ HOME }, reader(saved({ url: "https://cello.box", token: "sec\u0007ret-tök" }))))
    expect(fromFile).toContain("config.json is not valid: the token has a character a token can't have")
    expect(fromFile).not.toContain("ret")
  })
})

describe("parseBoardUrl", () => {
  it("keeps https addresses, and http ones on this machine, without the trailing slash; nothing else", () => {
    expect(parseBoardUrl(" https://cello.box/ ")).toBe("https://cello.box")
    expect(parseBoardUrl("http://127.0.0.1:4747")).toBe("http://127.0.0.1:4747")
    expect(parseBoardUrl("http://cello.box")).toBeNull()
    expect(parseBoardUrl("http://127.0.0.1.evil.example")).toBeNull()
    expect(parseBoardUrl("ftp://cello.box")).toBeNull()
    expect(parseBoardUrl("cello.box")).toBeNull()
  })

  // Page links already start with the project key, so a path prefix would be doubled.
  it("is the bare origin: refuses a path, a query, a fragment or a user name and password", () => {
    expect(parseBoardUrl("https://cello.box:8443/")).toBe("https://cello.box:8443")
    expect(parseBoardUrl("https://cello.box/prefix/")).toBeNull()
    expect(parseBoardUrl("https://cello.box/prefix")).toBeNull()
    expect(parseBoardUrl("https://cello.box?x=1")).toBeNull()
    expect(parseBoardUrl("https://cello.box/#a")).toBeNull()
    expect(parseBoardUrl("https://u:pw@cello.box")).toBeNull()
    expect(parseBoardUrl("https://u@cello.box")).toBeNull()
  })
})

describe("readConfigFile", () => {
  it("reads the text and the mode, and is undefined for a missing file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-endpoint-"))
    const file = path.join(dir, "config.json")
    expect(readConfigFile(file)).toBeUndefined()
    fs.writeFileSync(file, "{}", { mode: 0o600 })
    expect(readConfigFile(file)).toEqual({ text: "{}", mode: fs.statSync(file).mode })
  })

  // Only no config means this Mac's board: one that's there but can't be read would otherwise split the data (CEL-237).
  it("is undefined when a file stands where its folder should be (ENOTDIR): there's no config", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-endpoint-"))
    fs.writeFileSync(path.join(dir, ".config"), "")
    expect(readConfigFile(configPath(dir))).toBeUndefined()
    expect(resolveEndpoint({ HOME: dir }, readConfigFile)).toEqual(localEndpoint(4747))
  })

  it("is an EndpointError naming the file when it's there but can't be read: a folder (EISDIR)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-endpoint-"))
    fs.mkdirSync(configPath(dir), { recursive: true })
    expect(() => readConfigFile(configPath(dir))).toThrow(EndpointError)
    expect(() => resolveEndpoint({ HOME: dir }, readConfigFile)).toThrow(`Can't read ${configPath(dir)} (EISDIR)`)
  })

  it.skipIf(process.getuid?.() === 0)("is an EndpointError for a folder this user can't enter (EACCES)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-endpoint-"))
    const file = configPath(dir)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, "{}", { mode: 0o600 })
    fs.chmodSync(path.dirname(file), 0o000)
    try {
      expect(() => readConfigFile(file)).toThrow(`Can't read ${file} (EACCES)`)
    } finally {
      fs.chmodSync(path.dirname(file), 0o700)
    }
  })
})
