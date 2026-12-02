// A board on another machine (CEL-237): CELLO_URL or `cello remote set` point every command at it, the token
// rides on the WebSocket handshake, and nothing falls back to this machine's data folder. A server on port 0
// with a token stands in for the box, so every command here also proves the token gets through.
import * as fs from "node:fs"
import * as path from "node:path"
import * as BunSocket from "@effect/platform-bun/BunSocket"
import { CelloClient, makeClientLayer, newCommandId } from "@cello/client/client"
import { parseCa } from "@cello/host/boardCa"
import { BOX_UPDATE_COMMANDS, configPath } from "@cello/host/endpoint"
import { TEST_INTERMEDIATE, TEST_LEAF, TEST_LEAF_KEY, TEST_OTHER_ROOT, TEST_ROOT } from "@cello/host/testing/tls"
import { parseVersion } from "@cello/release/updates"
import { APP_VERSION } from "@cello/release/version"
import { writePng, writeText } from "@cello/server/testing/media"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { cello } from "./cli.ts"

/** The box's token. */
const TOKEN = "b0x".repeat(22)

/** The board's own human, connected with the token. */
const connectHuman = (port: number) =>
  Layer.build(makeClientLayer(BunSocket.layerWebSocket(`ws://127.0.0.1:${port}/rpc`, { headers: { authorization: `Bearer ${TOKEN}` } }))).pipe(
    Effect.map((context) => Context.get(context, CelloClient)),
  )

/** A board with project CEL, and a `cello` that reaches it only through CELLO_URL (no CELLO_PORT, a data folder of its own). */
const setup = Effect.gen(function* () {
  const dir = yield* tempDataDir
  const running = yield* Scope.make()
  const { port } = yield* startServer(path.join(dir, "box"), { token: TOKEN }).pipe(Scope.provide(running))
  const human = yield* connectHuman(port).pipe(Scope.provide(running))
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Cello", key: "CEL" })
  const home = path.join(dir, "home")
  // This machine's data folder, the default under HOME.
  const localData = path.join(home, ".cello")
  const url = `http://127.0.0.1:${port}`
  // CELLO_PORT=1, where nothing answers, keeps every run off the live board's 4747 and makes it ignore the config
  // file. fileEnv leaves CELLO_PORT and CELLO_DATA_DIR unset, for the runs that test the file (readsConfigFile).
  const env = { HOME: home, CELLO_PORT: "1", CELLO_DATA_DIR: "" }
  const fileEnv = { HOME: home, CELLO_PORT: "", CELLO_DATA_DIR: "" }
  const run = (extra: Record<string, string> = {}, stdin?: string) =>
    cello({ port, cwd: dir, env: { ...env, CELLO_URL: url, CELLO_TOKEN: TOKEN, ...extra }, ...(stdin === undefined ? {} : { stdin }) })
  return { dir, port, url, home, localData, env, fileEnv, run, stop: Scope.close(running, Exit.void) }
})

describe("CELLO_URL", () => {
  it.live("sends every command to that board, and its links carry the board's address", () =>
    Effect.gen(function* () {
      const { run, url } = yield* setup
      const created = yield* run()("task", "create", "Remote task", "--project", "CEL")
      expect(created.failure).toBeNull()
      expect(created.out).toContain("CEL-1")
      const page = yield* run({}, "# Notes\n\nFrom the Mac.\n")("doc", "publish", "-", "--project", "CEL", "--slug", "notes", "--json")
      expect(page.failure).toBeNull()
      expect(JSON.parse(page.out).url).toBe(`${url}/CEL/pages/notes`)
    }).pipe(Effect.scoped))

  it.live("uploads a page's files and a comment's images to that board, with the token", () =>
    Effect.gen(function* () {
      const { run, dir, url } = yield* setup
      yield* run()("task", "create", "Remote task", "--project", "CEL")
      fs.writeFileSync(path.join(dir, "notes.md"), "# Notes\n\n![The board](board.png)\n")
      writeText(dir, "run.log", "Tests 3 passed")
      const png = writePng(dir, "board.png")
      const published = yield* run()("doc", "publish", "notes.md", "--project", "CEL", "--asset", "run.log", "--json")
      expect(published.failure).toBeNull()
      const page = (JSON.parse(published.out) as { result: { body: string; files: Array<{ id: string; name: string }> } }).result
      expect(page.files.map((f) => f.name)).toEqual(["run.log", "board.png"])
      const image = page.files[1]!.id
      expect(page.body).toBe(`# Notes\n\n![The board](/attachments/${image})\n`)
      const served = yield* Effect.promise(() => fetch(`${url}/attachments/${image}`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.arrayBuffer()))
      expect(Buffer.from(served).equals(fs.readFileSync(png))).toBe(true)
      expect((yield* run()("task", "comment", "CEL-1", "Shot", "--attach", "board.png")).out).toBe("Commented on CEL-1 with 1 image")
      // A wrong token is refused at the upload, with the board's address.
      expect((yield* run({ CELLO_TOKEN: "x".repeat(64) })("doc", "publish", "notes.md", "--project", "CEL")).failure).toContain(url)
    }).pipe(Effect.scoped))

  it.live("puts the token on the WebSocket handshake; a board that refuses it can't be reached", () =>
    Effect.gen(function* () {
      const seen: Array<string | null> = []
      const box = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            port: 0,
            hostname: "127.0.0.1",
            fetch: (request) => {
              seen.push(request.headers.get("authorization"))
              return new Response("no", { status: 401 })
            },
          })
        ),
        (server) => Effect.promise(() => server.stop(true)),
      )
      const { run } = yield* setup
      const url = `http://127.0.0.1:${box.port}`
      const result = yield* run({ CELLO_URL: url })("task", "list", "--project", "CEL")
      expect(seen).toEqual([`Bearer ${TOKEN}`])
      expect(result.failure).toMatch(new RegExp(`^Can't reach the board at ${url.replaceAll(".", String.raw`\.`)}\\b.*401.*\`cello remote status\`\\.$`))
    }).pipe(Effect.scoped))
})

describe("a board with a token", () => {
  it.live("refuses a wrong token with its address and the 401, and changes nothing", () =>
    Effect.gen(function* () {
      const { run, url } = yield* setup
      const refused = yield* run({ CELLO_TOKEN: "wrong".repeat(8) })("task", "create", "Not made", "--project", "CEL")
      expect(refused.failure).toContain(`Can't reach the board at ${url}`)
      expect(refused.failure).toContain("401")
      expect(refused.failure).not.toContain("wrong".repeat(8))
      expect((yield* run()("task", "list", "--project", "CEL")).out).not.toContain("Not made")
    }).pipe(Effect.scoped))
})

describe("a remote board that's down", () => {
  it.live("fails backup and backup list with its address, and never touches this machine's data folder", () =>
    Effect.gen(function* () {
      const { run, url, localData, stop } = yield* setup
      yield* stop
      const reach = `Can't reach the board at ${url}`
      expect((yield* run()("backup")).failure).toContain(reach)
      expect((yield* run()("backup", "list")).failure).toContain(reach)
      expect((yield* run()("task", "list", "--project", "CEL")).failure).toContain(reach)
      expect(fs.existsSync(localData)).toBe(false)
    }).pipe(Effect.scoped))
})

describe("restore", () => {
  // The rollback restores the Mac's frozen copy while the remote setting is still in place.
  it.live("stays on this machine's data folder with a remote board set, and never reads the config file", () =>
    Effect.gen(function* () {
      const { port, dir, fileEnv, home, localData } = yield* setup
      fs.mkdirSync(path.dirname(configPath(home)), { recursive: true })
      fs.writeFileSync(configPath(home), "not json", { mode: 0o644 }) // would fail any command that read it
      expect((yield* cello({ port, cwd: dir, env: fileEnv, readsConfigFile: true })("restore", "20261115-120000")).failure).toBe(
        `No backup 20261115-120000 in ${path.join(localData, "backups")}. Run \`cello backup list\` to see them.`,
      )
    }).pipe(Effect.scoped))
})

describe("the version check", () => {
  it.live("refuses a box an older minor than this cello, before the command runs, warns for an older patch, and lets an equal or newer one through", () =>
    Effect.gen(function* () {
      const { port, dir, env, url } = yield* setup
      const as = (version: string) =>
        cello({ port, cwd: dir, env: { ...env, CELLO_URL: url, CELLO_TOKEN: TOKEN }, build: { commit: null, version } })
      const update = `on the box \`${BOX_UPDATE_COMMANDS.join(" && ")}\``
      const refused = yield* as("99.0.0")("task", "create", "Not made", "--project", "CEL")
      expect(refused.failure).toBe(`The box runs ${APP_VERSION}, this cello is 99.0.0. Update the box first: \`cello backup\`, then ${update}.`)
      expect((yield* as(APP_VERSION)("task", "list", "--project", "CEL")).out).not.toContain("Not made")
      expect((yield* as("0.0.1")("task", "list", "--project", "CEL")).failure).toBeNull()
      const { major, minor, patch } = parseVersion(APP_VERSION)!
      const nextPatch = `${major}.${minor}.${patch + 1}`
      const warned = yield* as(nextPatch)("task", "list", "--project", "CEL")
      expect(warned.failure).toBeNull()
      expect(warned.err).toBe(`Warning: the box runs ${APP_VERSION}, this cello is ${nextPatch}. Update the box when you can: ${update}.`)
    }).pipe(Effect.scoped))

  it.live("lets backup, backup list and remote status through, since the refusal says to back up first", () =>
    Effect.gen(function* () {
      const { port, dir, env, url } = yield* setup
      const as = (version: string) =>
        cello({ port, cwd: dir, env: { ...env, CELLO_URL: url, CELLO_TOKEN: TOKEN }, build: { commit: null, version } })
      const taken = yield* as("99.0.0")("backup", "--json")
      expect(taken.failure).toBeNull()
      const { id } = JSON.parse(taken.out) as { id: string }
      const listed = yield* as("99.0.0")("backup", "list", "--json")
      expect(listed.failure).toBeNull()
      expect((JSON.parse(listed.out) as Array<{ id: string }>).map((b) => b.id)).toContain(id)
      expect((yield* as("99.0.0")("remote", "status")).failure).toBeNull()
    }).pipe(Effect.scoped))
})

describe("cello remote", () => {
  it.live("set saves the address and token (mode 600) and checks the board; commands then use it; clear goes back to this Mac", () =>
    Effect.gen(function* () {
      const { port, dir, env, fileEnv, url, home } = yield* setup
      const run = () => cello({ port, cwd: dir, env: fileEnv, readsConfigFile: true, build: { commit: "c602f25aaaa" } })
      // `remote set` writes the file and checks the board it saved, never the one CELLO_PORT names.
      const set = (stdin: string) => cello({ port, cwd: dir, env, stdin })

      expect((yield* cello({ port, cwd: dir, env, build: { commit: "c602f25aaaa" } })("remote", "status")).out).toBe([
        "Board     http://127.0.0.1:1 (this Mac; no remote set)",
        "Server    Cello isn't running on 127.0.0.1:1. Start it with `cello start`.",
        `This CLI  Cello ${APP_VERSION} (build c602f25)`,
      ].join("\n"))

      const saved = yield* set(`${TOKEN}\n`)("remote", "set", `${url}/`)
      const file = configPath(home)
      expect(saved).toEqual({ out: `Saved ${url} in ${file}. Every cello command now uses that board (Cello ${APP_VERSION}).`, failure: null })
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ url, token: TOKEN })

      expect((yield* run()("remote", "status")).out).toBe([
        `Board     ${url} (from ${file})`,
        `Server    Cello ${APP_VERSION} (build dev)`,
        `This CLI  Cello ${APP_VERSION} (build c602f25)`,
      ].join("\n"))
      expect((yield* run()("task", "create", "Through the file", "--project", "CEL")).failure).toBeNull()

      expect((yield* run()("remote", "clear")).out).toBe("Removed the remote board; cello uses this Mac's server again.")
      expect(fs.existsSync(file)).toBe(false)
      expect((yield* cello({ port, cwd: dir, env })("remote", "clear")).out).toBe("No remote board was set; nothing to remove.")
    }).pipe(Effect.scoped))

  it.live("set refuses an empty or malformed token or a bad address and saves nothing; a board that doesn't answer is saved but reported", () =>
    Effect.gen(function* () {
      const { port, dir, env, url, home, stop } = yield* setup
      const run = (stdin: string) => cello({ port, cwd: dir, env, stdin })
      expect((yield* run("")("remote", "set", url)).failure).toBe(
        "No token on stdin. Pipe it in from where it's kept, never a file: `ssh box 'sed -n \"s/^CELLO_SERVER_TOKEN=//p\" ~/cello-docker/.env' | cello remote set https://cello.box`.",
      )
      expect((yield* run("t")("remote", "set", "cello.box")).failure).toBe("Give the board's address: an https address, like https://cello.box (http only for this machine).")
      expect((yield* run("t")("remote", "set", `${url}/cello`)).failure).toBe("Give the board's address: an https address, like https://cello.box (http only for this machine).")
      const spaced = yield* run("sec ret\n")("remote", "set", url)
      expect(spaced.failure).toContain("The token on stdin has a character a token can't have")
      expect(spaced.failure).not.toContain("sec ret")
      expect(fs.existsSync(configPath(home))).toBe(false)
      yield* stop
      expect((yield* run("t")("remote", "set", url)).failure).toMatch(new RegExp(`^Saved ${url.replaceAll(".", String.raw`\.`)} in .*, but: Can't reach the board at `))
      expect(fs.existsSync(configPath(home))).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a config file others can read fails every command with how to fix it", () =>
    Effect.gen(function* () {
      const { port, dir, fileEnv, home } = yield* setup
      fs.mkdirSync(path.dirname(configPath(home)), { recursive: true })
      fs.writeFileSync(configPath(home), JSON.stringify({ url: "https://cello.box", token: "t" }), { mode: 0o644 })
      // CELLO_URL without a token reads the token from the file; were the file skipped, port 1 answers nothing.
      const run = cello({ port, cwd: dir, env: { ...fileEnv, CELLO_URL: "http://127.0.0.1:1" }, readsConfigFile: true })
      expect((yield* run("task", "list", "--project", "CEL")).failure).toBe(
        `config.json must be mode 600: run \`chmod 600 ${configPath(home)}\`.`,
      )
    }).pipe(Effect.scoped))
})

describe("a pinned certificate", () => {
  /**
   * An https server on 127.0.0.1 with the test chain, noting each request's Authorization header; it isn't a
   * board, so a WebSocket gets past TLS and no further.
   */
  const tlsBoard = Effect.acquireRelease(
    Effect.sync(() => {
      const seen: Array<string | null> = []
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        tls: { cert: `${TEST_LEAF}${TEST_INTERMEDIATE}`, key: TEST_LEAF_KEY },
        fetch: (request) => {
          seen.push(request.headers.get("authorization"))
          return new Response("not a board", { status: 404 })
        },
      })
      return { port: server.port, seen, server }
    }),
    ({ server }) => Effect.promise(() => server.stop(true)),
  )

  it.live("set pins --ca, or refuses a board no root this Mac trusts signs; commands then trust only the pinned root", () =>
    Effect.gen(function* () {
      const { port, dir, env, fileEnv, home } = yield* setup
      const box = yield* tlsBoard
      const url = `https://127.0.0.1:${box.port}`
      const set = (...args: string[]) => cello({ port, cwd: dir, env, stdin: `${TOKEN}\n` })("remote", "set", url, ...args)
      const status = () => cello({ port, cwd: dir, env: fileEnv, readsConfigFile: true })("remote", "status")

      // The test root is in no system store.
      const refused = yield* set()
      expect(refused.failure).toContain(`No certificate this Mac trusts signed ${url}'s`)
      expect(refused.failure).toContain("nothing was saved")
      expect(fs.existsSync(configPath(home))).toBe(false)
      fs.writeFileSync(path.join(dir, "intermediate.pem"), TEST_INTERMEDIATE)
      expect((yield* set("--ca", "intermediate.pem")).failure).toBe("--ca must be a root CA (self-signed, CA:TRUE); CN=Cello Test Intermediate isn't one.")
      expect(fs.existsSync(configPath(home))).toBe(false)
      // Neither sent a request, so the token never left.
      expect(box.seen).toEqual([])

      fs.writeFileSync(path.join(dir, "root.pem"), TEST_ROOT)
      const saved = yield* set("--ca", "root.pem")
      // Past TLS: the server answers the handshake with its 404.
      expect(saved.failure).toMatch(new RegExp(`^Saved ${url.replaceAll(".", String.raw`\.`)} in .*, but: Can't reach the board at .*101`))
      // The token went out once, over the connection that trusts only the pinned root.
      expect(box.seen).toEqual([`Bearer ${TOKEN}`])
      expect(JSON.parse(fs.readFileSync(configPath(home), "utf8"))).toEqual({ url, token: TOKEN, ca: parseCa(TEST_ROOT) })
      const pinned = (yield* status()).out.split("\n")
      expect(pinned[1]).toMatch(/^Pinned {4}CN=Cello Test Root \(SHA-256 [0-9A-F:]{95}\)$/)
      expect(pinned[2]).toContain("101")

      // A root with the same name but another key: TLS refuses before the token goes out.
      const config = JSON.parse(fs.readFileSync(configPath(home), "utf8"))
      fs.writeFileSync(configPath(home), JSON.stringify({ ...config, ca: TEST_OTHER_ROOT }), { mode: 0o600 })
      const other = (yield* status()).out.split("\n")[2]!
      expect(other).toContain(`Can't reach the board at ${url}`)
      expect(other).toContain("certificate")

      expect((yield* set("--ca", "missing.pem")).failure).toBe("Can't read --ca missing.pem.")
    }).pipe(Effect.scoped))
})
