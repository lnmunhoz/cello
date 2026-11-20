// CEL-214: the Claude Code plugin is kept current by every command of a compiled `cello`, so a release
// never leaves it behind (Lucas ran 0.8.0 with 0.4.17's plugin installed). A compiled build (scripts/build.ts
// marks it) brings an installed plugin folder up to date before any command, hooks included, silently, and
// never touches a settings file; from source (tests, worktree dev runs, `bun src/bin.ts`) it never writes.
// Every test uses a temp HOME and a temp TMPDIR: nothing reads the real ~/.claude or ~/.local/share.
import * as fs from "node:fs"
import * as path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { CLAUDE_PLUGIN_FILES, OWN_FILES, writePluginFolder } from "../../src/claudePlugin.ts"
import { CELLO_HOOKS, formatSettings, installCello } from "../../src/claudeSettings.ts"
import type { CliBuild } from "../../src/env.ts"
import { cello, installSetup, rememberProject } from "./cli.ts"

const COMPILED: CliBuild = { commit: null, compiled: true }
const PLUGIN_JSON = "cello/.claude-plugin/plugin.json"
const ORCHESTRATE = "cello/commands/orchestrate.md"

/** The plugin an old Cello wrote: every file but with the version and one command changed, and a file that is gone since. */
const oldPlugin = () => [
  ...CLAUDE_PLUGIN_FILES.map((file) =>
    file.path === PLUGIN_JSON
      ? { path: file.path, text: file.text.replace(/"version": "[^"]+"/, '"version": "0.4.17"') }
      : file.path === ORCHESTRATE
      ? { path: file.path, text: "Old orchestrate.\n" }
      : file
  ),
  { path: "cello/commands/work.md", text: "Gone since.\n" },
]

/** Every settings file under `dir`, with its bytes, so a command that wrote one shows. */
const settingsBytes = (dir: string) => {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.startsWith("settings")) out[full] = fs.readFileSync(full, "utf8")
    }
  }
  walk(dir)
  return out
}

/**
 * A repo whose settings.local.json holds Cello the way an old install wrote it (so there's a settings file a
 * refresh must leave alone), and a plugin folder of 0.4.17. Written directly: running the install is most of
 * a test's work (CEL-121).
 */
const installedOld = Effect.gen(function* () {
  const setup = yield* installSetup
  const folder = path.join(setup.home, ".local", "share", "cello", "claude-plugin")
  const old = installCello({}, { hooks: CELLO_HOOKS, plugin: { folder, declare: true, enable: true }, permission: true })
  const file = path.join(setup.repo, ".claude", "settings.local.json")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, formatSettings(old.settings, { indent: "  ", newline: "\n" }))
  writePluginFolder(folder, oldPlugin())
  return { ...setup, folder, read: (p: string) => fs.readFileSync(path.join(folder, p), "utf8") }
})

describe("a compiled cello keeps the plugin folder current", () => {
  it.live("`cello --version` rewrites an old plugin folder, prints only the version, and leaves every settings file as it was", () =>
    Effect.gen(function* () {
      const { dir, repo, home, folder, read } = yield* installedOld
      const before = settingsBytes(dir)
      expect(Object.keys(before).length).toBeGreaterThan(0)
      const run = cello({ port: 1, env: { HOME: home }, cwd: repo, build: COMPILED })
      const version = yield* run("--version")
      expect(version.failure).toBeNull()
      expect(version.out).toMatch(/^cello v\d+\.\d+\.\d+\S* \(build [^)]*\)$/)
      for (const file of CLAUDE_PLUGIN_FILES) expect(read(file.path), file.path).toBe(file.text)
      expect(fs.existsSync(path.join(folder, "cello/commands/work.md"))).toBe(false)
      expect(JSON.parse(read(OWN_FILES))).toEqual(CLAUDE_PLUGIN_FILES.map((f) => f.path).sort())
      expect(settingsBytes(dir)).toEqual(before)
    }).pipe(Effect.scoped))

  it.live("a same-version folder with other text is left alone (builds of one version don't undo each other); a missing file is healed", () =>
    Effect.gen(function* () {
      const { repo, home, folder, read } = yield* installedOld
      // Same version as this build, other text: a dev build in a worktree, say.
      writePluginFolder(folder, CLAUDE_PLUGIN_FILES.map((file) => (file.path === ORCHESTRATE ? { path: file.path, text: "Same version, other text.\n" } : file)))
      const run = cello({ port: 1, env: { HOME: home }, cwd: repo, build: COMPILED })
      expect((yield* run("--version")).failure).toBeNull()
      expect(read(ORCHESTRATE)).toBe("Same version, other text.\n")
      fs.rmSync(path.join(folder, "cello/commands/orchestrate.md"))
      expect((yield* run("--version")).failure).toBeNull()
      expect(read(ORCHESTRATE)).toBe(CLAUDE_PLUGIN_FILES.find((f) => f.path === ORCHESTRATE)!.text)
    }).pipe(Effect.scoped))

  it.live("from source (a build that isn't compiled, or none) the folder is never written", () =>
    Effect.gen(function* () {
      const { repo, home, folder, read } = yield* installedOld
      for (const build of [undefined, { commit: null }, { commit: null, compiled: false }] as const) {
        const run = cello({ port: 1, env: { HOME: home }, cwd: repo, ...(build ? { build } : {}) })
        expect((yield* run("--version")).failure).toBeNull()
        expect(read(ORCHESTRATE)).toBe("Old orchestrate.\n")
        expect(fs.existsSync(path.join(folder, "cello/commands/work.md"))).toBe(true)
      }
    }).pipe(Effect.scoped))

  it.live("a folder newer than this Cello is left as it is; a Cello that never installed anything creates nothing", () =>
    Effect.gen(function* () {
      const { dir, repo, home, folder, read } = yield* installedOld
      const newer = CLAUDE_PLUGIN_FILES.map((file) =>
        file.path === PLUGIN_JSON ? { path: file.path, text: file.text.replace(/"version": "[^"]+"/, '"version": "99.0.0"') } : file.path === ORCHESTRATE ? { path: file.path, text: "From the future.\n" } : file
      )
      writePluginFolder(folder, newer)
      expect((yield* cello({ port: 1, env: { HOME: home }, cwd: repo, build: COMPILED })("--version")).failure).toBeNull()
      expect(read(ORCHESTRATE)).toBe("From the future.\n")

      const fresh = path.join(dir, "fresh-home")
      expect((yield* cello({ port: 1, env: { HOME: fresh }, cwd: repo, build: COMPILED })("--version")).failure).toBeNull()
      expect(fs.existsSync(fresh)).toBe(false)
    }).pipe(Effect.scoped))

  it.live("a plugin folder inside Cello's data folder is left alone, and a missing HOME is no trouble", () =>
    Effect.gen(function* () {
      const { dir, repo, home, folder, read } = yield* installedOld
      const data = path.join(dir, "xdg")
      const inside = path.join(data, "cello", "claude-plugin")
      writePluginFolder(inside, oldPlugin())
      const run = cello({ port: 1, env: { HOME: home, XDG_DATA_HOME: data, CELLO_DATA_DIR: data }, cwd: repo, build: COMPILED })
      expect((yield* run("--version")).failure).toBeNull()
      expect(fs.readFileSync(path.join(inside, ORCHESTRATE), "utf8")).toBe("Old orchestrate.\n")
      // The folder under HOME isn't the one these commands use, so it's as it was too.
      expect(read(ORCHESTRATE)).toBe("Old orchestrate.\n")
      expect(folder).not.toBe(inside)
      const noHome = cello({ port: 1, env: { HOME: "" }, cwd: repo, build: COMPILED })
      expect((yield* noHome("--version")).failure).toBeNull()
    }).pipe(Effect.scoped))

  it.live("a hook refreshes it too, and still prints only its own JSON", () =>
    Effect.gen(function* () {
      const { dir, repo, home, read } = yield* installedOld
      const tmp = fs.mkdtempSync(path.join(dir, "tmp-"))
      rememberProject(tmp, 1, repo)
      const stdin = JSON.stringify({
        session_id: "2fd0505c-417a-4167-acfe-2d66080fcae0",
        cwd: repo,
        hook_event_name: "PreToolUse",
        tool_name: "Artifact",
        tool_input: { file_path: "/tmp/report.html" },
        tool_use_id: "toolu_01",
      })
      const hook = yield* cello({ port: 1, env: { HOME: home, TMPDIR: tmp }, cwd: repo, build: COMPILED, stdin })("hook", "claude", "pre-tool-use")
      expect(hook.failure).toBeNull()
      expect(JSON.parse(hook.out).hookSpecificOutput.permissionDecision).toBe("deny")
      expect(hook.err).toBeUndefined()
      expect(read(ORCHESTRATE)).toBe(CLAUDE_PLUGIN_FILES.find((f) => f.path === ORCHESTRATE)!.text)
    }).pipe(Effect.scoped))

  it.live("a folder it can't write is no failure: the command runs, prints what it prints, and the folder stays as it was", () =>
    Effect.gen(function* () {
      const { repo, home, folder, read } = yield* installedOld
      const commands = path.join(folder, "cello", "commands")
      fs.chmodSync(commands, 0o555)
      try {
        const version = yield* cello({ port: 1, env: { HOME: home }, cwd: repo, build: COMPILED })("--version")
        expect(version.failure).toBeNull()
        expect(version.err).toBeUndefined()
        expect(read(ORCHESTRATE)).toBe("Old orchestrate.\n")
      } finally {
        fs.chmodSync(commands, 0o755)
      }
    }).pipe(Effect.scoped))
})
