// Finding the user's own `claude` for Cello chat (CEL-153, docs/internals/chat-agent.md). macOS only.
//
// An app opened from the Finder gets launchd's PATH, not the shell's, so this asks the login shell for its PATH
// (`$SHELL -lc`, about 90 ms) and looks `claude` up in it here. Never the output of `command -v`: a `claude`
// shell function in .zshrc makes it print `claude`. Only when that PATH has none does it ask an interactive
// shell (`-ilc`, 0.5-1 s), where nvm sets PATH; then the usual install folders. Every supported install is a
// native binary, so `claude --version` tells whether it runs and how old it is. It also reads the sign-in keys of
// the user's settings.json, which chat's `settingSources: []` skips.
import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"

/** The first `claude` whose canUseTool names the MCP server a tool came from; chat keys its trust on that. */
export const CLAUDE_FLOOR = "2.1.274"

export type ClaudeProbe =
  | { readonly kind: "not-found" }
  | { readonly kind: "cannot-start"; readonly path: string; readonly detail: string }
  | { readonly kind: "outdated"; readonly path: string; readonly version: string }
  /** `PATH`: what `claude` should run with. */
  | { readonly kind: "found"; readonly path: string; readonly version: string; readonly PATH: string }

export type Run = (
  command: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
) => Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }>

/** "2.1.333 (Claude Code)" → "2.1.333": claude's own line, else a first word that is a version; never any x.y.z in a warning. */
export const parseClaudeVersion = (output: string): string | null => {
  const own = /^(\d+\.\d+\.\d+) \(Claude Code\)/m.exec(output)
  if (own) return own[1]!
  const first = output.trim().split(/\s+/)[0] ?? ""
  return /^\d+\.\d+\.\d+$/.test(first) ? first : null
}

/** Whether `version` is `floor` or newer, part by part. */
export const atLeast = (version: string, floor: string): boolean => {
  const a = version.split(".").map(Number)
  const b = floor.split(".").map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return true
}

/** The usual install folders; the ones in HOME only when HOME is set. */
const fallbackDirs = (home: string | undefined) => [...(home ? [path.join(home, ".local/bin"), path.join(home, ".claude/local")] : []), "/opt/homebrew/bin"]

/** PATH with only its absolute folders: a relative one would resolve against wherever chat runs. */
const absolutePath = (pathValue: string): string => pathValue.split(":").filter((dir) => path.isAbsolute(dir)).join(":")

const onPath = (pathValue: string, isExecutable: (file: string) => boolean): string | null =>
  absolutePath(pathValue).split(":").filter(Boolean).map((dir) => path.join(dir, "claude")).find(isExecutable) ?? null

/** The first executable `claude` in PATH's absolute folders, then in the usual install folders. */
export const searchClaude = (pathValue: string, home: string | undefined, isExecutable: (file: string) => boolean): string | null =>
  onPath(pathValue, isExecutable) ?? onPath(fallbackDirs(home).join(":"), isExecutable)

const realFile = (file: string): string => {
  try {
    return fs.realpathSync(file)
  } catch {
    return file
  }
}

const isExecutableFile = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

const runFile: Run = (command, args, env) =>
  new Promise((resolve) => {
    // shortcut: a fixed 10 s limit for a shell or `claude --version`; raise it if slow machines report cannot-start.
    execFile(command, [...args], { env: env as NodeJS.ProcessEnv, timeout: 10_000, encoding: "utf8" }, (error, stdout, stderr) =>
      resolve({ ok: error === null, stdout, stderr }))
  })

/** The PATH a shell prints between markers, so nothing its rc or logout files print can stand in for it. */
const shellPath = async (run: Run, env: Readonly<Record<string, string | undefined>>, flags: "-lc" | "-ilc"): Promise<string | null> => {
  // printenv, not `echo $PATH`: fish keeps PATH as a list and echoes it with spaces. Both by absolute path, so
  // neither a relative SHELL nor a `printenv` earlier on the inherited PATH picks what runs. `;` and echo work
  // in sh, zsh, bash and fish alike.
  const shell = env.SHELL && path.isAbsolute(env.SHELL) ? env.SHELL : "/bin/zsh"
  const result = await run(shell, [flags, "echo __CELLO_PATH__; /usr/bin/printenv PATH; echo __CELLO_PATH_END__"], env)
  const printed = /^__CELLO_PATH__\n(.*)\n__CELLO_PATH_END__$/m.exec(result.stdout)?.[1]
  const PATH = absolutePath(printed?.trim() ?? "")
  return result.ok && PATH !== "" ? PATH : null
}

/**
 * Finds `claude`, checks it starts and is new enough, and gives the PATH to run it with. `path` is the real file
 * (symlinks resolved), so the `--version` checked here and the spawn later run the same binary.
 */
export const findClaude = async (
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly run?: Run; readonly isExecutable?: (file: string) => boolean; readonly realpath?: (file: string) => string } = {},
): Promise<ClaudeProbe> => {
  const run = options.run ?? runFile
  const isExecutable = options.isExecutable ?? isExecutableFile
  const realpath = options.realpath ?? realFile
  const base = (await shellPath(run, env, "-lc")) ?? absolutePath(env.PATH ?? "")
  let PATH = base
  let found = onPath(base, isExecutable)
  if (found === null) {
    const interactive = await shellPath(run, env, "-ilc")
    found = interactive === null ? null : onPath(interactive, isExecutable)
    if (found !== null) PATH = interactive!
  }
  if (found === null) {
    found = searchClaude("", env.HOME, isExecutable)
    if (found === null) return { kind: "not-found" }
    PATH = [base, path.dirname(found)].filter(Boolean).join(":")
  }
  found = realpath(found)
  const result = await run(found, ["--version"], { ...env, PATH })
  const version = result.ok ? parseClaudeVersion(result.stdout) : null
  if (version === null) {
    const detail = (result.stderr || result.stdout).trim().split("\n")[0] || "claude --version gave no version"
    return { kind: "cannot-start", path: found, detail }
  }
  if (!atLeast(version, CLAUDE_FLOOR)) return { kind: "outdated", path: found, version }
  return { kind: "found", path: found, version, PATH }
}

export interface SignIn {
  readonly env?: Readonly<Record<string, string>>
  readonly apiKeyHelper?: string
}

/** `env` and `apiKeyHelper` from settings.json in $CLAUDE_CONFIG_DIR, else ~/.claude; nothing else, and nothing when unreadable. */
export const signInSettings = (env: Readonly<Record<string, string | undefined>>, readFile: (file: string) => string = (file) => fs.readFileSync(file, "utf8")): SignIn => {
  const dir = env.CLAUDE_CONFIG_DIR || (env.HOME ? path.join(env.HOME, ".claude") : null)
  if (dir === null) return {}
  let settings: unknown
  try {
    settings = JSON.parse(readFile(path.join(dir, "settings.json")))
  } catch {
    return {}
  }
  const { env: vars, apiKeyHelper } = (typeof settings === "object" && settings !== null ? settings : {}) as Record<string, unknown>
  const strings = typeof vars === "object" && vars !== null && !Array.isArray(vars)
    ? Object.fromEntries(Object.entries(vars).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : null
  return {
    ...(strings === null ? {} : { env: strings }),
    ...(typeof apiKeyHelper === "string" ? { apiKeyHelper } : {}),
  }
}
