// `bun run try`: opens this worktree's build of the desktop app for the human to try (CEL-255).
// It builds the CLI, starts a board server on a free dev port with the worktree's own .cello folder
// (or joins the one already running for it), adds a Demo project to an empty board, and opens the
// app next to the installed Cello. Closing the app stops the server it started. Never the live board:
// ~/.cello and port 4747 are refused. For the human only; agents test UI in Docker (docs/testing.md).
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"

const LIVE_PORT = 4747
const FIRST_DEV_PORT = 4748

/** Why this run would touch the human's live board, or null when it's safe. */
export const realBoardProblem = (options: { readonly dataDir: string; readonly port: number; readonly home: string }): string | null => {
  if (path.resolve(options.dataDir) === path.resolve(options.home, ".cello")) return "try never opens ~/.cello, the live board."
  if (options.port === LIVE_PORT) return `try never uses port ${LIVE_PORT}, the live board's.`
  return null
}

/** The first port from `start` that `isFree` accepts, skipping the live board's port. */
export const firstFreePort = async (start: number, isFree: (port: number) => Promise<boolean>): Promise<number> => {
  for (let port = start; port < start + 50; port++) {
    if (port !== LIVE_PORT && (await isFree(port))) return port
  }
  throw new Error(`No free port from ${start} to ${start + 49}.`)
}

/** The port in a server.lock whose process is alive; null for no lock, a dead one, or one with no port yet. */
export const liveLockPort = (lock: string | null, isAlive: (pid: number) => boolean): number | null => {
  if (lock === null) return null
  try {
    const parsed: unknown = JSON.parse(lock)
    if (typeof parsed !== "object" || parsed === null) return null
    const { pid, port } = parsed as { pid?: unknown; port?: unknown }
    if (typeof pid !== "number" || typeof port !== "number" || port <= 0) return null
    return isAlive(pid) ? port : null
  } catch {
    return null
  }
}

const portIsFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const server = net.createServer()
    server.once("error", () => resolve(false))
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)))
  })

const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const fail = (message: string): never => {
  console.error(`try: ${message}`)
  process.exit(1)
}

const run = (command: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) => {
  const result = spawnSync(command[0]!, command.slice(1), { cwd, env, stdio: "inherit" })
  if (result.status !== 0) fail(`${command.join(" ")} failed in ${cwd}.`)
}

/** Starts `cello start`, its output copied to `logFile`, and resolves once it prints its banner; rejects if it exits first. */
const startServer = (cello: string, env: NodeJS.ProcessEnv, logFile: string): Promise<ChildProcess> =>
  new Promise((resolve, reject) => {
    const child = spawn(cello, ["start"], { env, stdio: ["ignore", "pipe", "pipe"] })
    const log = fs.createWriteStream(logFile, { flags: "a" })
    let output = ""
    let ready = false
    const onData = (chunk: Buffer) => {
      log.write(chunk)
      if (ready) return
      output += chunk.toString()
      if (/Cello is running at /.test(output)) {
        ready = true
        resolve(child)
      }
    }
    child.stdout?.on("data", onData)
    child.stderr?.on("data", onData)
    child.once("exit", (code) => reject(new Error(`cello start exited (${code}):\n${output.trim()}`)))
  })

/** Adds the Demo project with three tasks, unless the board already has it. */
const seedDemo = (cello: string, env: NodeJS.ProcessEnv) => {
  const made = spawnSync(cello, ["project", "create", "--key", "DEMO", "--color", "#F59E0B", "Demo"], { env, encoding: "utf8" })
  if (made.status !== 0) {
    if (/key DEMO is taken/.test(made.stdout + made.stderr)) return
    fail(`couldn't add the Demo project:\n${made.stdout}${made.stderr}`)
  }
  for (const title of ["Review pricing page", "Fix login redirect", "Add dark mode toggle"]) {
    spawnSync(cello, ["task", "create", "--project", "DEMO", "--status", "Todo", title], { env, stdio: "ignore" })
  }
  console.log("try: added the Demo project (DEMO-1 to DEMO-3)")
}

const main = async () => {
  const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim() || fail("not in a git checkout.")
  const dataDir = path.join(root, ".cello")
  const cello = path.join(root, "apps/cli/dist/cello")

  if (!fs.existsSync(path.join(root, "node_modules"))) run(["bun", "install"], root)
  console.log("try: building the CLI")
  run(["bun", "run", "build"], path.join(root, "apps/cli"))

  const lockFile = path.join(dataDir, "server.lock")
  const joined = liveLockPort(fs.existsSync(lockFile) ? fs.readFileSync(lockFile, "utf8") : null, processAlive)
  const port = joined ?? (await firstFreePort(Number(process.env.CELLO_PORT) || FIRST_DEV_PORT, portIsFree))
  const problem = realBoardProblem({ dataDir, port, home: os.homedir() })
  if (problem) fail(problem)

  // The app's own user data per worktree: the app allows one copy per user-data folder, so a shared one
  // would only bring another worktree's window to the front.
  const env = { ...process.env, CELLO_PORT: String(port), CELLO_DATA_DIR: dataDir, CELLO_DESKTOP_USER_DATA: path.join(dataDir, "desktop") }
  fs.mkdirSync(path.join(dataDir, "logs"), { recursive: true })
  const logFile = path.join(dataDir, "logs/try-server.log")
  const server = joined === null ? await startServer(cello, env, logFile).catch((error: unknown) => fail(error instanceof Error ? error.message : String(error))) : null
  const stopServer = () => {
    if (server?.pid) server.kill("SIGTERM")
  }
  process.on("SIGINT", () => {
    stopServer()
    process.exit(130)
  })

  seedDemo(cello, env)
  console.log(`try: board on http://127.0.0.1:${port} (data in ${dataDir}); opening the app`)
  // Async, so the server's output keeps draining into its log while the app runs.
  const app = spawn("bun", ["run", "dev"], { cwd: path.join(root, "apps/desktop"), env, stdio: "inherit" })
  app.once("exit", (code) => {
    stopServer()
    process.exit(code ?? 0)
  })
}

if (import.meta.main) await main()
