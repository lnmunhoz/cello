// CEL-214: `cello install claude` installs Cello once, for every project, in ~/.claude/settings.json, and
// takes Cello's entries out of the project files an older install wrote: this repo's and every project's on
// the board. It removes only what Cello wrote (the user's own hooks, a `cello@cello: false`, the committed
// settings.json and a repo that isn't a project stay), keeps a copy of each file it changes OUTSIDE the repos
// (a local file may hold tokens, and `git add -A` must not commit the copy), writes the plugin folder first,
// the user file next and the cleanups last, and one odd repo never fails the install. Against a real server
// and temp repos, with a temp HOME: nothing touches the real ~/.claude or ~/.local/share.
import * as fs from "node:fs"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { beforeAll, describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { CELLO_HOOKS, formatSettings, installCello } from "../../src/claudeSettings.ts"
import { cello, gitRepo } from "./cli.ts"

/** A port nothing listens on. */
const deadPort = () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port
  probe.stop(true)
  return port
}

/**
 * What an old `cello install claude` (no flag: this project, this machine) left in a repo's settings.local.json,
 * with a hook of the repo's own before Cello's and a setting: written here rather than by running the install
 * again and again, which is most of a test's work (CEL-121). The plugin's folder is the one under `home`.
 */
const oldInstall = (repo: string, home: string) => {
  const folder = path.join(home, ".local", "share", "cello", "claude-plugin")
  const installed = installCello({ hooks: { PreToolUse: [NEBULA] }, model: "opus" }, { hooks: CELLO_HOOKS, plugin: { folder, declare: true, enable: true }, permission: true })
  const file = path.join(repo, ".claude", "settings.local.json")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, formatSettings(installed.settings, { indent: "  ", newline: "\n" }))
}

/** The hook a repo wrote itself, which a cleanup must leave. */
const NEBULA = { matcher: "Bash", hooks: [{ type: "command", command: "nebula hook pre-tool-use" }] }

/**
 * One server for the whole file (a server and its migrations per test took most of a test's time, and past
 * Vitest's 5 s under load: CEL-121); every test makes its own HOME and repos in a folder of its own, removed
 * when it ends, and its own projects on the shared board (their names are numbered, so their keys are free).
 * These tests run `cello` in this process: no real OS process is the point, so they take no UNDER_LOAD.
 */
let shared: { readonly port: number; readonly root: string }
let numbered = 0
beforeAll(() =>
  Effect.gen(function* () {
    const root = yield* tempDataDir
    const { port } = yield* startServer(path.join(root, "data"))
    shared = { port, root }
  })
)

/**
 * Projects `app` and `other` on the board and a git repo `plain` that is no project, a temp HOME; `app`, `other`
 * and `plain` each hold a settings.local.json an old `cello install claude` wrote, with a hook of its own
 * added. `run(cwd)` is `cello` there, with a fake `cello` on PATH.
 */
const world = Effect.gen(function* () {
  const { port, root } = shared
  const dir = fs.mkdtempSync(path.join(root, "t-"))
  yield* Effect.addFinalizer(() => Effect.sync(() => fs.rmSync(dir, { recursive: true, force: true })))
  const home = path.join(dir, "home")
  const bin = path.join(dir, "bin")
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, "cello"), "#!/bin/sh\n", { mode: 0o755 })
  const run = (cwd: string, options: { readonly port?: number; readonly env?: Record<string, string> } = {}) =>
    cello({ port: options.port ?? port, env: { HOME: home, PATH: bin, ...options.env }, cwd })
  const app = gitRepo(dir, "app")
  const other = gitRepo(dir, "other")
  const plain = gitRepo(dir, "plain")
  const human = yield* connect(port)
  const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
  numbered++
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: `App ${numbered}`, repoPath: app })
  yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: `Other ${numbered}`, repoPath: other })
  const local = (repo: string) => path.join(repo, ".claude", "settings.local.json")
  for (const repo of [app, other, plain]) oldInstall(repo, home)
  const user = path.join(home, ".claude", "settings.json")
  const plugin = path.join(home, ".local", "share", "cello", "claude-plugin")
  // Folders and the old files the world starts with, for "nothing else changed" checks.
  const before = Object.fromEntries([app, other, plain].map((repo) => [repo, fs.readFileSync(local(repo), "utf8")]))
  return { dir, port, home, run, app, other, plain, local, user, plugin, before, human }
})

/** The copies the sweep kept of a repo's settings.local.json: <share>/cello/settings-backups/<repo name>-<hash>/. */
const sweepBackups = (home: string, repo: string): ReadonlyArray<string> => {
  const root = path.join(home, ".local", "share", "cello", "settings-backups")
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root).filter((d) => d.startsWith(`${path.basename(repo)}-`))
    .flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => path.join(root, d, f))).sort()
}

/** `git status --porcelain --untracked-files=all` of a repo, as a list of lines. */
const gitStatus = (repo: string) => Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], { cwd: repo }).stdout.toString().split("\n").filter(Boolean)

/** What a project's file holds once Cello's entries are gone: the repo's own hook and model. */
const LEFT = { model: "opus", hooks: { PreToolUse: [NEBULA] } }

describe("cello install claude (every project)", () => {
  it.live("writes the user's file with everything, and takes Cello's entries out of this repo's and every board project's file, leaving what a repo wrote itself", () =>
    Effect.gen(function* () {
      const { run, app, other, plain, home, local, user, plugin, before } = yield* world
      const gitBefore = { [app]: gitStatus(app), [other]: gitStatus(other) }
      const installed = yield* run(path.join(app, "src"))("install", "claude")
      expect(installed.failure).toBeNull()

      const settings = JSON.parse(fs.readFileSync(user, "utf8"))
      expect(Object.keys(settings.hooks)).toEqual(["Stop", "PostToolUse", "PreToolUse", "PostToolUseFailure", "SubagentStart", "SubagentStop"])
      expect(settings.enabledPlugins).toEqual({ "cello@cello": true })
      expect(settings.extraKnownMarketplaces).toEqual({ cello: { source: { source: "directory", path: plugin } } })
      expect(settings.permissions).toEqual({ allow: ["Bash(cello:*)"] })
      expect(fs.existsSync(path.join(plugin, "cello", "commands", "orchestrate.md"))).toBe(true)

      for (const repo of [app, other]) {
        expect(JSON.parse(fs.readFileSync(local(repo), "utf8"))).toEqual(LEFT)
        // The copy is outside the repo, with the old bytes, private, and named in the line that names the file.
        const [copy, ...more] = sweepBackups(home, repo)
        expect(more).toEqual([])
        expect(fs.readFileSync(copy!, "utf8")).toBe(before[repo])
        expect(fs.statSync(copy!).mode & 0o777).toBe(0o600)
        expect(installed.out).toContain(`Removed Cello's Claude Code hooks, plugin and Bash(cello:*) rule from ${local(repo)}; ${user} covers every project now. Kept the old file as ${copy}, outside the repo.`)
        // Nothing new for git to commit in the repo: no .bak next to the file.
        expect(fs.existsSync(`${local(repo)}.bak`)).toBe(false)
        expect(gitStatus(repo)).toEqual(gitBefore[repo])
      }
      // A repo that isn't a project on the board isn't Cello's to clean.
      expect(fs.readFileSync(local(plain), "utf8")).toBe(before[plain])
      expect(sweepBackups(home, plain)).toEqual([])
      expect(installed.out).not.toContain(local(plain))
    }).pipe(Effect.scoped))

  it.live("the user's file keeps its first pristine copy: a later change never overwrites the .bak, the copy goes to .bak.1", () =>
    Effect.gen(function* () {
      const { run, app, user } = yield* world
      fs.mkdirSync(path.dirname(user), { recursive: true })
      const original = `${JSON.stringify({ model: "opus", env: { TOKEN: "secret" } }, null, 2)}\n`
      fs.writeFileSync(user, original)
      expect((yield* run(app)("install", "claude")).out).toContain(`Kept the old file as ${user}.bak.`)
      expect(fs.readFileSync(`${user}.bak`, "utf8")).toBe(original)

      // Cello's hooks change in the user's file later (an older install's, or edited by hand), and install fixes them.
      const installed = fs.readFileSync(user, "utf8")
      const edited = JSON.parse(installed)
      delete edited.hooks.Stop
      const editedText = `${JSON.stringify(edited, null, 2)}\n`
      fs.writeFileSync(user, editedText)
      const again = yield* run(app)("install", "claude")
      expect(again.out).toContain(`Kept the old file as ${user}.bak.1.`)
      expect(fs.readFileSync(`${user}.bak`, "utf8")).toBe(original)
      expect(fs.readFileSync(`${user}.bak.1`, "utf8")).toBe(editedText)
    }).pipe(Effect.scoped))

  it.live("projects in every workspace are swept, not only the first one's", () =>
    Effect.gen(function* () {
      const { dir, run, app, home, local, human } = yield* world
      const second = (yield* human["workspace.create"]({ commandId: newCommandId(), name: "Client work" })).result
      const third = (yield* human["workspace.create"]({ commandId: newCommandId(), name: "Side projects" })).result
      const repos = [gitRepo(dir, "client"), gitRepo(dir, "side")]
      yield* human["project.create"]({ commandId: newCommandId(), workspaceId: second.id, name: "Client", key: "CLI", repoPath: repos[0]! })
      yield* human["project.create"]({ commandId: newCommandId(), workspaceId: third.id, name: "Side", key: "SID", repoPath: repos[1]! })
      for (const repo of repos) oldInstall(repo, home)
      // The first workspace's project too, installed `--local` before the user's file has Cello.
      const installed = yield* run(app)("install", "claude")
      expect(installed.failure).toBeNull()
      for (const repo of repos) {
        expect(JSON.parse(fs.readFileSync(local(repo), "utf8"))).toEqual(LEFT)
        expect(installed.out).toContain(`from ${local(repo)};`)
        expect(sweepBackups(home, repo)).toHaveLength(1)
      }
      expect(JSON.parse(fs.readFileSync(local(app), "utf8"))).toEqual(LEFT)
    }).pipe(Effect.scoped))

  it.live("a user file with cello@cello: false doesn't turn the plugin off where a project had it on: only the hooks and the rule leave", () =>
    Effect.gen(function* () {
      const { run, app, other, local, user, plugin } = yield* world
      fs.mkdirSync(path.dirname(user), { recursive: true })
      fs.writeFileSync(user, `${JSON.stringify({ enabledPlugins: { "cello@cello": false } }, null, 2)}\n`)
      const installed = yield* run(app)("install", "claude")
      expect(installed.failure).toBeNull()
      expect(installed.out).toContain(`Cello's Claude Code plugin is turned off in ${user}`)
      for (const repo of [app, other]) {
        const settings = JSON.parse(fs.readFileSync(local(repo), "utf8"))
        expect(settings.enabledPlugins).toEqual({ "cello@cello": true })
        expect(settings.extraKnownMarketplaces).toEqual({ cello: { source: { source: "directory", path: plugin } } })
        expect(settings.hooks).toEqual({ PreToolUse: [NEBULA] })
        expect(settings).not.toHaveProperty("permissions")
        expect(settings.model).toBe("opus")
      }
    }).pipe(Effect.scoped))

  it.live("again changes nothing, and says so; --user is the same as no flag", () =>
    Effect.gen(function* () {
      const { run, app, other, local, user, plugin } = yield* world
      yield* run(app)("install", "claude")
      const files = [user, local(app), local(other)]
      const before = files.map((file) => fs.readFileSync(file, "utf8"))
      const again = yield* run(app)("install", "claude", "--user")
      expect(again).toEqual({
        out: [
          `Cello's Claude Code hooks are already in ${user}.`,
          `Cello's Claude Code plugin is already enabled in ${user}, and its files in ${plugin} are current.`,
          `\`cello\` commands are already allowed in ${user}.`,
        ].join("\n"),
        failure: null,
      })
      expect(files.map((file) => fs.readFileSync(file, "utf8"))).toEqual(before)
      expect((yield* run(app)("install", "claude")).out).toBe(again.out)
    }).pipe(Effect.scoped))

  it.live("a cello@cello: false in a project's file stays, with the rest of that file; Cello's marketplace and hooks there go", () =>
    Effect.gen(function* () {
      const { run, app, other, local } = yield* world
      const settings = JSON.parse(fs.readFileSync(local(other), "utf8"))
      settings.enabledPlugins = { "cello@cello": false }
      fs.writeFileSync(local(other), `${JSON.stringify(settings, null, 2)}\n`)
      expect((yield* run(app)("install", "claude")).failure).toBeNull()
      expect(JSON.parse(fs.readFileSync(local(other), "utf8"))).toEqual({ ...LEFT, enabledPlugins: { "cello@cello": false } })
    }).pipe(Effect.scoped))

  it.live("the committed .claude/settings.json is never touched, even with Cello's hooks in it", () =>
    Effect.gen(function* () {
      const { run, app, other } = yield* world
      const shared = path.join(other, ".claude", "settings.json")
      const text = `${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "cello hook claude stop", timeout: 10 }] }] } }, null, 2)}\n`
      fs.writeFileSync(shared, text)
      expect((yield* run(app)("install", "claude")).failure).toBeNull()
      expect(fs.readFileSync(shared, "utf8")).toBe(text)
      expect(fs.existsSync(`${shared}.bak`)).toBe(false)
    }).pipe(Effect.scoped))

  it.live("a project file that is a symlink stays one: the file it points at is the one cleaned", () =>
    Effect.gen(function* () {
      const { dir, run, app, other, home, local, before } = yield* world
      const target = path.join(dir, "dotfiles-settings.local.json")
      fs.renameSync(local(other), target)
      fs.symlinkSync(target, local(other))
      expect((yield* run(app)("install", "claude")).failure).toBeNull()
      expect(fs.lstatSync(local(other)).isSymbolicLink()).toBe(true)
      expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual(LEFT)
      expect(fs.existsSync(`${target}.bak`)).toBe(false)
      expect(fs.readFileSync(sweepBackups(home, other)[0]!, "utf8")).toBe(before[other])
    }).pipe(Effect.scoped))

  it.live("a project file that isn't valid JSON is skipped with a line, and the others are still cleaned", () =>
    Effect.gen(function* () {
      const { run, app, other, local, user } = yield* world
      fs.writeFileSync(local(other), "{ broken")
      const installed = yield* run(app)("install", "claude")
      expect(installed.failure).toBeNull()
      expect(installed.out).toContain(`Left ${local(other)} alone: it isn't valid JSON. Fix it, then run \`cello install claude\` again.`)
      expect(fs.readFileSync(local(other), "utf8")).toBe("{ broken")
      expect(JSON.parse(fs.readFileSync(local(app), "utf8"))).toEqual(LEFT)
      expect(fs.existsSync(user)).toBe(true)
    }).pipe(Effect.scoped))

  it.live("a file it can't write is left with a line and the install still succeeds; the user's file is already written by then", () =>
    Effect.gen(function* () {
      const { run, app, other, home, local, user, before } = yield* world
      const folder = path.dirname(local(other))
      fs.chmodSync(folder, 0o555)
      try {
        const installed = yield* run(app)("install", "claude")
        expect(installed.failure).toBeNull()
        expect(installed.out).toContain(`Couldn't update ${local(other)}:`)
        expect(fs.readFileSync(local(other), "utf8")).toBe(before[other])
        // The copy made for the write that failed is taken away again: nothing changed, nothing is kept.
        expect(sweepBackups(home, other)).toEqual([])
        expect(JSON.parse(fs.readFileSync(user, "utf8")).hooks.Stop).toBeDefined()
        expect(JSON.parse(fs.readFileSync(local(app), "utf8"))).toEqual(LEFT)
      } finally {
        fs.chmodSync(folder, 0o755)
      }
    }).pipe(Effect.scoped))

  it.live("a broken user file refuses before anything is written: no plugin folder, no cleanup", () =>
    Effect.gen(function* () {
      const { run, app, other, local, user, plugin, before } = yield* world
      fs.mkdirSync(path.dirname(user), { recursive: true })
      fs.writeFileSync(user, "{ broken")
      expect(yield* run(app)("install", "claude")).toEqual({
        out: "",
        failure: `Can't update ${user}: it isn't valid JSON. Fix it first; Cello won't overwrite it.`,
      })
      expect(fs.readFileSync(user, "utf8")).toBe("{ broken")
      expect(fs.existsSync(plugin)).toBe(false)
      expect(fs.readFileSync(local(app), "utf8")).toBe(before[app])
      expect(fs.readFileSync(local(other), "utf8")).toBe(before[other])
    }).pipe(Effect.scoped))

  it.live("with the server down, only this repo's file is cleaned, and it says how to do the rest", () =>
    Effect.gen(function* () {
      const { run, app, other, local, user, before } = yield* world
      const installed = yield* run(app, { port: deadPort() })("install", "claude")
      expect(installed.failure).toBeNull()
      expect(installed.out).toContain(
        "The Cello server didn't answer, so only this repo's file was checked. Start it (`cello start`) and run `cello install claude` again to tidy the other projects'.",
      )
      expect(JSON.parse(fs.readFileSync(local(app), "utf8"))).toEqual(LEFT)
      expect(fs.readFileSync(local(other), "utf8")).toBe(before[other])
      expect(fs.existsSync(user)).toBe(true)
      // Later, with the server up, the other project is tidied too.
      expect((yield* run(app)("install", "claude")).out).toContain(`Removed Cello's Claude Code hooks, plugin and Bash(cello:*) rule from ${local(other)}`)
      expect(JSON.parse(fs.readFileSync(local(other), "utf8"))).toEqual(LEFT)
    }).pipe(Effect.scoped))

  it.live("from a linked worktree it cleans the main checkout's file, and every project's too", () =>
    Effect.gen(function* () {
      const { dir, run, app, other, local } = yield* world
      const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: app })
      git("commit", "-q", "--allow-empty", "-m", "init")
      const worktree = path.join(dir, "app-wt")
      git("worktree", "add", "-q", worktree)
      expect((yield* run(worktree)("install", "claude")).failure).toBeNull()
      expect(JSON.parse(fs.readFileSync(local(app), "utf8"))).toEqual(LEFT)
      expect(fs.existsSync(path.join(worktree, ".claude"))).toBe(false)
      expect(JSON.parse(fs.readFileSync(local(other), "utf8"))).toEqual(LEFT)
    }).pipe(Effect.scoped))
})

describe("cello install claude --local", () => {
  it.live("still writes this project's settings.local.json for this machine, with no cleanup and no server call", () =>
    Effect.gen(function* () {
      const { dir, run, other, plain, local, user } = yield* world
      const fresh = gitRepo(dir, "fresh")
      const installed = yield* run(fresh, { port: deadPort() })("install", "claude", "--local")
      expect(installed.failure).toBeNull()
      expect(installed.out.split("\n")[0]).toBe(`Installed Cello's Claude Code hooks in ${local(fresh)} (this machine only):`)
      expect(Object.keys(JSON.parse(fs.readFileSync(local(fresh), "utf8")).hooks)).toHaveLength(6)
      expect(fs.existsSync(user)).toBe(false)
      expect(fs.existsSync(`${local(other)}.bak`)).toBe(false)
      expect(fs.existsSync(`${local(plain)}.bak`)).toBe(false)
    }).pipe(Effect.scoped))

  it.live("refuses once the user's file already has Cello's hooks, and writes nothing", () =>
    Effect.gen(function* () {
      const { dir, run, app, local, user } = yield* world
      yield* run(app)("install", "claude")
      const fresh = gitRepo(dir, "fresh")
      expect(yield* run(fresh)("install", "claude", "--local")).toEqual({
        out: "",
        failure: `Cello is already installed for every project in ${user}, so a copy in this project would only run twice. ` +
          "To use Cello in this project only, run `cello uninstall claude` first.",
      })
      expect(fs.existsSync(local(fresh))).toBe(false)
    }).pipe(Effect.scoped))

  it.live("--user, --local and --shared are one choice", () =>
    Effect.gen(function* () {
      const { run, app } = yield* world
      const pick = "Pick one: --user (every project, the default), --local (this project on this machine) or --shared (this project, committed)."
      for (const flags of [["--user", "--shared"], ["--local", "--shared"], ["--user", "--local"]]) {
        expect(yield* run(app)("install", "claude", ...flags)).toEqual({ out: "", failure: pick })
      }
    }).pipe(Effect.scoped))
})

describe("cello init --hooks", () => {
  it.live("installs for every project, in the user's file, and cleans the old copies", () =>
    Effect.gen(function* () {
      const { dir, run, app, local, user } = yield* world
      const fresh = gitRepo(dir, "fresh")
      const created = yield* run(fresh)("init", "--hooks", "--skip-detect")
      expect(created.failure).toBeNull()
      expect(created.out).toContain(`Installed Cello's Claude Code hooks in ${user} (every project):`)
      expect(fs.existsSync(local(fresh))).toBe(false)
      expect(JSON.parse(fs.readFileSync(local(app), "utf8"))).toEqual(LEFT)
      const json = JSON.parse((yield* run(fresh)("init", "--hooks", "--skip-detect", "--json")).out)
      expect(json.hooks).toMatchObject({ file: user, changed: false })
    }).pipe(Effect.scoped))
})
