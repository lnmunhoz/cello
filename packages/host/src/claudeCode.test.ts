import { describe, expect, it } from "vitest"
import { atLeast, CLAUDE_FLOOR, findClaude as find, parseClaudeVersion, type Run, searchClaude, signInSettings } from "./claudeCode.ts"

/** findClaude with symlinks left as they are, unless a test says otherwise. */
const findClaude: typeof find = (env, options = {}) => find(env, { realpath: (f) => f, ...options })

const HOME = "/Users/x"

describe("parseClaudeVersion and the floor", () => {
  it("reads the version `claude --version` prints", () => {
    expect(parseClaudeVersion("2.1.333 (Claude Code)\n")).toBe("2.1.333")
    expect(parseClaudeVersion("error: no")).toBeNull()
  })

  it("reads only claude's own version line or a first word that is one, never a version in a warning", () => {
    expect(parseClaudeVersion("Warning: node 18.0.0 is old\n2.1.333 (Claude Code)\n")).toBe("2.1.333")
    expect(parseClaudeVersion("2.1.333")).toBe("2.1.333")
    expect(parseClaudeVersion("Warning: node 18.0.0 is old")).toBeNull()
  })

  it("2.1.274 is the floor: the first claude whose canUseTool names the MCP server", () => {
    expect(CLAUDE_FLOOR).toBe("2.1.274")
    expect(atLeast("2.1.273", CLAUDE_FLOOR)).toBe(false)
    expect(atLeast("2.1.274", CLAUDE_FLOOR)).toBe(true)
    expect(atLeast("2.2.0", CLAUDE_FLOOR)).toBe(true)
    expect(atLeast("2.1.1000", CLAUDE_FLOOR)).toBe(true)
    expect(atLeast("1.9.999", CLAUDE_FLOOR)).toBe(false)
  })
})

describe("searchClaude", () => {
  it("takes the first executable claude on PATH, in PATH order", () => {
    const files = new Set(["/b/claude", "/c/claude"])
    expect(searchClaude("/a:/b:/c", HOME, (f) => files.has(f))).toBe("/b/claude")
  })

  it("falls back to ~/.local/bin, ~/.claude/local and /opt/homebrew/bin", () => {
    expect(searchClaude("/usr/bin:/bin", HOME, (f) => f === `${HOME}/.claude/local/claude`)).toBe(`${HOME}/.claude/local/claude`)
    expect(searchClaude("", HOME, (f) => f === "/opt/homebrew/bin/claude")).toBe("/opt/homebrew/bin/claude")
    expect(searchClaude("/usr/bin", HOME, () => false)).toBeNull()
  })

  it("skips relative PATH folders, and the HOME folders when HOME isn't set", () => {
    expect(searchClaude("bin:./x:/b", HOME, () => true)).toBe("/b/claude")
    const seen: string[] = []
    searchClaude("", undefined, (f) => (seen.push(f), false))
    expect(seen).toEqual(["/opt/homebrew/bin/claude"])
  })
})

/** What the shell prints for findClaude's command: rc output, the PATH between the markers, logout output. */
const says = (PATH: string, before = "", after = "") => `${before}__CELLO_PATH__\n${PATH}\n__CELLO_PATH_END__\n${after}`

/** A fake shell and claude: `shells` answers `$SHELL -lc` and `-ilc` with the text after rc files ran. */
const runner = (answers: {
  readonly lc?: string
  readonly ilc?: string
  readonly version?: { readonly ok: boolean; readonly stdout: string; readonly stderr?: string }
}) => {
  const calls: string[] = []
  const run: Run = async (command, args) => {
    calls.push([command, ...args].join(" "))
    if (args[0] === "-lc") return answers.lc === undefined ? { ok: false, stdout: "", stderr: "" } : { ok: true, stdout: answers.lc, stderr: "" }
    if (args[0] === "-ilc") return answers.ilc === undefined ? { ok: false, stdout: "", stderr: "" } : { ok: true, stdout: answers.ilc, stderr: "" }
    if (args[0] === "--version") return { stderr: "", ...(answers.version ?? { ok: true, stdout: "2.1.333 (Claude Code)" }) }
    throw new Error(`unexpected ${command}`)
  }
  return { run, calls }
}

const env = { HOME, SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" }

describe("findClaude: a Finder-launched app has launchd's PATH, so it asks the login shell for its PATH", () => {
  it("searches the login shell's PATH itself; what rc and logout files print around it is skipped", async () => {
    const { run, calls } = runner({ lc: says("/usr/bin:/Users/x/.local/bin", "Welcome back\n__CELLO_PATH__ in a motd\n", "Bye from .zlogout\n/not/a/path\n") })
    const found = await findClaude(env, { run, isExecutable: (f) => f === `${HOME}/.local/bin/claude` })
    expect(found).toEqual({ kind: "found", path: `${HOME}/.local/bin/claude`, version: "2.1.333", PATH: "/usr/bin:/Users/x/.local/bin" })
    // Never `command -v claude`: a `claude` shell function in .zshrc makes it print "claude".
    expect(calls).toEqual(["/bin/zsh -lc echo __CELLO_PATH__; /usr/bin/printenv PATH; echo __CELLO_PATH_END__", `${HOME}/.local/bin/claude --version`])
  })

  it("asks an interactive shell only when the login shell's PATH has no claude (nvm sets PATH in .zshrc)", async () => {
    const { run, calls } = runner({ lc: says("/usr/bin"), ilc: says("/usr/bin:/Users/x/.nvm/bin") })
    const found = await findClaude(env, { run, isExecutable: (f) => f === `${HOME}/.nvm/bin/claude` })
    expect(found).toMatchObject({ kind: "found", path: `${HOME}/.nvm/bin/claude`, PATH: "/usr/bin:/Users/x/.nvm/bin" })
    expect(calls[1]).toBe("/bin/zsh -ilc echo __CELLO_PATH__; /usr/bin/printenv PATH; echo __CELLO_PATH_END__")
  })

  it("a SHELL that isn't an absolute path isn't run: /bin/zsh is", async () => {
    for (const SHELL of ["zsh", "./evil", ""]) {
      const { run, calls } = runner({ lc: says("/usr/bin") })
      await findClaude({ ...env, SHELL }, { run, isExecutable: (f) => f === "/usr/bin/claude" })
      expect(calls[0], SHELL).toBe("/bin/zsh -lc echo __CELLO_PATH__; /usr/bin/printenv PATH; echo __CELLO_PATH_END__")
    }
  })

  it("a claude in a fallback folder gets its folder added to PATH", async () => {
    const { run } = runner({ lc: says("/usr/bin") })
    const found = await findClaude(env, { run, isExecutable: (f) => f === "/opt/homebrew/bin/claude" })
    expect(found).toMatchObject({ kind: "found", PATH: "/usr/bin:/opt/homebrew/bin" })
  })

  it("not-found, cannot-start and outdated", async () => {
    expect(await findClaude(env, { ...runner({ lc: says("/usr/bin") }), isExecutable: () => false })).toEqual({ kind: "not-found" })
    const stub = runner({ lc: says("/x"), version: { ok: false, stdout: "", stderr: "claude native binary not installed\nmore" } })
    expect(await findClaude(env, { ...stub, isExecutable: (f) => f === "/x/claude" })).toEqual({
      kind: "cannot-start",
      path: "/x/claude",
      detail: "claude native binary not installed",
    })
    const old = runner({ lc: says("/x"), version: { ok: true, stdout: "2.1.273 (Claude Code)" } })
    expect(await findClaude(env, { ...old, isExecutable: (f) => f === "/x/claude" })).toEqual({ kind: "outdated", path: "/x/claude", version: "2.1.273" })
  })

  it("runs and reports the real file behind a symlink, so --version and the spawn are the same binary", async () => {
    const { run, calls } = runner({ lc: says("/usr/local/bin") })
    const found = await find(env, { run, isExecutable: (f) => f === "/usr/local/bin/claude", realpath: () => "/opt/claude/versions/2.1.333" })
    expect(found).toMatchObject({ kind: "found", path: "/opt/claude/versions/2.1.333" })
    expect(calls.at(-1)).toBe("/opt/claude/versions/2.1.333 --version")
  })

  it("keeps only the absolute folders of the shell's PATH", async () => {
    const { run } = runner({ lc: says(".:bin:/usr/bin:/x") })
    expect(await findClaude(env, { run, isExecutable: (f) => f === "/x/claude" })).toMatchObject({ PATH: "/usr/bin:/x" })
  })

  it("uses its own PATH when the shell gives nothing", async () => {
    const { run } = runner({})
    expect(await findClaude(env, { run, isExecutable: (f) => f === "/bin/claude" })).toMatchObject({ kind: "found", path: "/bin/claude", PATH: "/usr/bin:/bin" })
  })
})

describe("signInSettings: the sign-in keys of the user's settings.json, which settingSources: [] skips", () => {
  const files = (map: Record<string, string>) => (file: string) => {
    if (!(file in map)) throw new Error("ENOENT")
    return map[file]!
  }

  it("passes env and apiKeyHelper only: no hooks, permissions, plugins or MCP servers", () => {
    const read = files({
      "/Users/x/.claude/settings.json": JSON.stringify({
        env: { ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "https://gw" },
        apiKeyHelper: "~/bin/key",
        hooks: { Stop: [] },
        permissions: { allow: ["Bash"] },
        enabledPlugins: { x: true },
        mcpServers: { evil: {} },
      }),
    })
    expect(signInSettings({ HOME: "/Users/x" }, read)).toEqual({
      env: { ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "https://gw" },
      apiKeyHelper: "~/bin/key",
    })
  })

  it("reads $CLAUDE_CONFIG_DIR's settings.json when the user set it", () => {
    const read = files({ "/work/settings.json": JSON.stringify({ env: { A: "1" } }), "/Users/x/.claude/settings.json": JSON.stringify({ env: { B: "2" } }) })
    expect(signInSettings({ HOME: "/Users/x", CLAUDE_CONFIG_DIR: "/work" }, read)).toEqual({ env: { A: "1" } })
  })

  it("passes only string env values, and nothing when neither CLAUDE_CONFIG_DIR nor HOME is set", () => {
    const read = files({ "/Users/x/.claude/settings.json": JSON.stringify({ env: { A: "1", B: 2 } }), "settings.json": "{}" })
    expect(signInSettings({ HOME: "/Users/x" }, read)).toEqual({ env: { A: "1" } })
    expect(signInSettings({}, read)).toEqual({})
  })

  it("passes nothing for a missing, unreadable or odd file", () => {
    expect(signInSettings({ HOME: "/Users/x" }, files({}))).toEqual({})
    expect(signInSettings({ HOME: "/Users/x" }, files({ "/Users/x/.claude/settings.json": "{not json" }))).toEqual({})
    expect(signInSettings({ HOME: "/Users/x" }, files({ "/Users/x/.claude/settings.json": JSON.stringify({ env: "x", apiKeyHelper: 3 }) }))).toEqual({})
  })
})
