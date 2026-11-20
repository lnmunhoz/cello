// The Claude Code plugin (CEL-64): its files live in apps/cli/claude-plugin/ and travel inside the
// binary through the generated claudePluginFiles.ts, which can't drift from them. `cello install
// claude` writes them to a folder of Cello's own (XDG_DATA_HOME, else ~/.local/share), rewriting only
// what changed and only ever removing files it wrote there itself.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { APP_VERSION } from "@cello/release/version"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { CLAUDE_PLUGIN_FILES, OWN_FILES, pluginFolder, refreshPluginFolder, writePluginFolder } from "./claudePlugin.ts"
import { PLUGIN_FILES_MODULE, PLUGIN_SOURCE_DIR, pluginFilesModule, readPluginSource } from "./claudePluginSource.ts"

describe("the embedded plugin", () => {
  it("is exactly apps/cli/claude-plugin/ on disk: every file, nothing more (run `bun run docs:cli` after editing it)", () => {
    const onDisk = readPluginSource(PLUGIN_SOURCE_DIR)
    expect(CLAUDE_PLUGIN_FILES).toEqual(onDisk)
    expect(fs.readFileSync(PLUGIN_FILES_MODULE, "utf8")).toBe(pluginFilesModule(onDisk))
  })

  it("is a marketplace named cello holding one plugin named cello, at Cello's version", () => {
    const text = (p: string) => CLAUDE_PLUGIN_FILES.find((f) => f.path === p)?.text ?? ""
    const marketplace = JSON.parse(text(".claude-plugin/marketplace.json"))
    expect(marketplace.name).toBe("cello")
    expect(marketplace.plugins).toEqual([expect.objectContaining({ name: "cello", source: "./cello" })])
    const plugin = JSON.parse(text("cello/.claude-plugin/plugin.json"))
    expect(plugin).toMatchObject({ name: "cello", version: APP_VERSION })
    expect(CLAUDE_PLUGIN_FILES.map((f) => f.path)).toEqual(expect.arrayContaining([
      "cello/commands/orchestrate.md",
      "cello/commands/brainstorm.md",
      "cello/skills/cello/SKILL.md",
      "cello/agents/builder.md",
      "cello/agents/reviewer.md",
    ]))
  })

  it("the module lists files in a stable order and keeps their text byte for byte", () => {
    const files = [{ path: "b.md", text: "two `ticks` and ${not} a template\n" }, { path: "a/x.json", text: "{}" }]
    const module = pluginFilesModule(files)
    expect(module).toContain(JSON.stringify("two `ticks` and ${not} a template\n"))
    expect(module.indexOf("\"a/x.json\"")).toBeLessThan(module.indexOf("\"b.md\""))
  })
})

// /cello:brainstorm (CEL-209): a thread for ideas only. It files each idea on the board, linked to the
// tasks that already cover it, and builds nothing.
describe("/cello:brainstorm files ideas on the board and builds nothing (CEL-209)", () => {
  const brainstorm = CLAUDE_PLUGIN_FILES.find((f) => f.path === "cello/commands/brainstorm.md")?.text ?? ""

  it("says it's planning only: no code, no claim, no worktree", () => {
    expect(brainstorm).toMatch(/^---\ndescription: .+\n/)
    for (const rule of ["No code", "cello task claim", "cello task stage"]) expect(brainstorm, rule).toContain(rule)
    expect(brainstorm).not.toContain('isolation: "worktree"')
  })

  it("searches before it creates, keeps the person's words, links related tasks and places them in milestones", () => {
    for (const step of ["cello context", "cello search", "cello task comment", "cello task create", "--status Backlog", "--milestone", "cello milestone list", "cello task move"]) {
      expect(brainstorm, step).toContain(step)
    }
    expect(brainstorm.indexOf("cello search")).toBeLessThan(brainstorm.indexOf("cello task create"))
  })

  it("names no project's keys, paths or agents", () => {
    expect(brainstorm).not.toMatch(/\bCEL-\d/)
    expect(brainstorm).not.toContain("cello-builder")
  })
})

// The project's lifecycle lives in its own LIFECYCLE.md (CEL-168): which steps, which agents, where they
// work and how work lands differ per project (Cello merges branches from worktrees; ThaiLookup commits
// to develop in the main checkout). The plugin keeps only the board mechanics every project shares.
describe("the plugin follows the project's LIFECYCLE.md (CEL-168)", () => {
  const text = (p: string) => CLAUDE_PLUGIN_FILES.find((f) => f.path === p)?.text ?? ""
  const orchestrate = text("cello/commands/orchestrate.md")
  const REPO_ROOT = path.join(import.meta.dirname, "../../..")
  const workflows = (doc: string) =>
    doc.split(/^### /m).slice(1).map((part) => ({ name: part.split("\n")[0]!.trim(), body: part.split(/^## /m)[0]! }))
  const templateHeadings = () => {
    const template = /````markdown\n([\s\S]*?)\n````/.exec(orchestrate)?.[1] ?? ""
    return template.split("\n").filter((line) => line.startsWith("## "))
  }

  it("orchestrate reads LIFECYCLE.md before it runs a task, and hard-codes no project's flow", () => {
    expect(orchestrate.indexOf("LIFECYCLE.md")).toBeGreaterThan(-1)
    expect(orchestrate.indexOf("LIFECYCLE.md")).toBeLessThan(orchestrate.indexOf("cello task claim"))
    for (const projectStep of ["commit on its branch", "in its own worktree", "Give it the task's text, the branch and its worktree"]) {
      expect(orchestrate, projectStep).not.toContain(projectStep)
    }
    // A worktree is only how LIFECYCLE.md's "Where agents work" is honoured, never the default.
    const worktreeLines = orchestrate.split("\n").filter((line) => line.includes('isolation: "worktree"'))
    expect(worktreeLines.length).toBeGreaterThan(0)
    for (const line of worktreeLines) expect(line).toContain("Where agents work")
  })

  it("orchestrate keeps the board mechanics every project shares", () => {
    for (const mechanic of ["cello sessions orchestrate on", "cello task claim", "cello task stage", "cello task ask", "cello inbox --wait", "cello task submit", "cello task done", "Merge after approval"]) {
      expect(orchestrate, mechanic).toContain(mechanic)
    }
  })

  it("without a LIFECYCLE.md, orchestrate drafts one from the repo, asks on the card, and writes it before running tasks", () => {
    const missing = orchestrate.slice(orchestrate.indexOf("## No LIFECYCLE.md yet"))
    expect(missing.startsWith("## No LIFECYCLE.md yet")).toBe(true)
    for (const step of ["AGENTS.md", ".claude/agents/", "cello context", "cello task ask", "Write"]) expect(missing, step).toContain(step)
  })

  it("ships a template whose sections cover a lifecycle: workflows, agents, where they work, how work lands, after it lands, releases", () => {
    expect(templateHeadings()).toEqual(["## Workflows", "## Agents", "## Where agents work", "## How work lands", "## After it lands", "## Releases"])
  })

  // Lucas: "different types of workflows inside that ... the orchestrator agent can dictate which one to
  // use for each feature, for each kind of specific task".
  it("LIFECYCLE.md lists named workflows, each saying when to use it; the template shows several", () => {
    const template = /````markdown\n([\s\S]*?)\n````/.exec(orchestrate)?.[1] ?? ""
    expect(workflows(template).length).toBeGreaterThan(1)
    for (const workflow of workflows(template)) expect(workflow.body, workflow.name).toMatch(/^Use it when: /m)
  })

  it("orchestrate picks one workflow per task, says which and why on the card, takes a change from the person, and asks when none fits", () => {
    const pick = orchestrate.slice(orchestrate.indexOf("**Pick each task's workflow**"), orchestrate.indexOf("Plan the order"))
    for (const part of ["Use it when", "cello task comment", "because", "change it", "None fits", "cello task ask"]) expect(pick, part).toContain(part)
    // Picked at the start, before the first step runs.
    expect(orchestrate.indexOf("**Pick each task's workflow**")).toBeLessThan(orchestrate.indexOf("## Each task, step by step"))
  })

  it("Cello's own LIFECYCLE.md has every section of the template, and AGENTS.md points to it instead of holding the flow", () => {
    const lifecycle = fs.readFileSync(path.join(REPO_ROOT, "LIFECYCLE.md"), "utf8")
    for (const heading of templateHeadings()) expect(lifecycle, heading).toContain(`\n${heading}\n`)
    // Today's flow is `feature`; AGENTS.md's "small changes skip steps 1-4" is a workflow of its own.
    // `research` (CEL-212): a question decided before anything is planned; nothing is built.
    expect(workflows(lifecycle).map((w) => w.name)).toEqual(["feature", "small", "research"])
    for (const workflow of workflows(lifecycle)) expect(workflow.body, workflow.name).toMatch(/^Use it when: /m)
    const agents = fs.readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8")
    expect(agents).toContain("LIFECYCLE.md")
    expect(agents).not.toContain("## How a task flows")
  })

  // Lucas: "a specific research agent ... comes back with the plan for me to review or give input" (CEL-212).
  it("Cello's research workflow runs a read-only cello-researcher that checks repos, publishes a report and asks on the card", () => {
    const lifecycle = fs.readFileSync(path.join(REPO_ROOT, "LIFECYCLE.md"), "utf8")
    const research = workflows(lifecycle).find((w) => w.name === "research")?.body ?? ""
    for (const part of ["cello-researcher", "cello doc publish", "cello task ask", "cello task done"]) expect(research, part).toContain(part)
    // With Merge after approval on, `cello task done` refuses until the human approves, so research ends with a packet (CEL-224).
    expect(research).toContain("cello task submit")
    expect(research.indexOf("cello task submit")).toBeLessThan(research.indexOf("cello task done"))
    const researcher = fs.readFileSync(path.join(REPO_ROOT, ".claude/agents/cello-researcher.md"), "utf8")
    const tools = /^tools: (.*)$/m.exec(researcher)?.[1] ?? ""
    expect(tools).toContain("WebSearch")
    for (const writer of ["Edit", "Write", "NotebookEdit"]) expect(tools.split(/,\s*/)).not.toContain(writer)
    expect(researcher).toMatch(/^model: opus$/m)
    expect(researcher).toContain("gh api repos/")
  })

  it("the builder and reviewer agents assume no worktree or branch: the brief and LIFECYCLE.md say where they work", () => {
    const builder = text("cello/agents/builder.md")
    const reviewer = text("cello/agents/reviewer.md")
    expect(builder).not.toMatch(/^isolation:/m)
    for (const agent of [builder, reviewer]) {
      expect(agent).toContain("LIFECYCLE.md")
      // Both ways a project keeps work, not one of them assumed.
      expect(agent).toMatch(/worktree/)
      expect(agent).toMatch(/main checkout|checkout shared with other sessions/)
    }
    expect(reviewer).toMatch(/working-tree diff/)
  })

  it("/cello:work is gone, and nothing the plugin ships points to it", () => {
    expect(CLAUDE_PLUGIN_FILES.map((f) => f.path)).not.toContain("cello/commands/work.md")
    for (const file of CLAUDE_PLUGIN_FILES) expect(file.text, file.path).not.toContain("/cello:work")
  })
})

describe("pluginFolder", () => {
  it("is $XDG_DATA_HOME/cello/claude-plugin, else ~/.local/share/cello/claude-plugin", () => {
    expect(pluginFolder({ HOME: "/home/me", XDG_DATA_HOME: "/data" })).toBe("/data/cello/claude-plugin")
    expect(pluginFolder({ HOME: "/home/me" })).toBe("/home/me/.local/share/cello/claude-plugin")
    // The spec says a relative XDG_DATA_HOME is to be ignored.
    expect(pluginFolder({ HOME: "/home/me", XDG_DATA_HOME: "data" })).toBe("/home/me/.local/share/cello/claude-plugin")
    expect(pluginFolder({})).toBeNull()
  })
})

describe("writePluginFolder", () => {
  let dir = ""
  let folder = ""
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-plugin-")))
    folder = path.join(dir, "share", "cello", "claude-plugin")
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const files = [
    { path: ".claude-plugin/marketplace.json", text: "{ \"name\": \"cello\" }\n" },
    { path: "cello/commands/work.md", text: "Work.\n" },
  ]
  const read = (p: string) => fs.readFileSync(path.join(folder, p), "utf8")

  it("writes every file, creating the folders, and says it changed something", () => {
    expect(writePluginFolder(folder, files)).toEqual({ changed: true })
    expect(read(".claude-plugin/marketplace.json")).toBe("{ \"name\": \"cello\" }\n")
    expect(read("cello/commands/work.md")).toBe("Work.\n")
    expect(JSON.parse(read(OWN_FILES))).toEqual([".claude-plugin/marketplace.json", "cello/commands/work.md"])
  })

  it("writing the same files again changes nothing on disk", () => {
    writePluginFolder(folder, files)
    // Back-dated, so a rewrite would show as a new modification time.
    for (const p of [...files.map((f) => f.path), OWN_FILES]) fs.utimesSync(path.join(folder, p), new Date(0), new Date(0))
    expect(writePluginFolder(folder, files)).toEqual({ changed: false })
    for (const p of [...files.map((f) => f.path), OWN_FILES]) expect(fs.statSync(path.join(folder, p)).mtimeMs).toBe(0)
  })

  it("a newer Cello rewrites what changed and removes files it wrote that are gone, leaving files it didn't write", () => {
    writePluginFolder(folder, files)
    fs.writeFileSync(path.join(folder, "cello/commands/mine.md"), "The person's own.\n")
    const next = [{ path: ".claude-plugin/marketplace.json", text: "{ \"name\": \"cello\", \"v\": 2 }\n" }, { path: "cello/agents/builder.md", text: "Build.\n" }]
    expect(writePluginFolder(folder, next)).toEqual({ changed: true })
    expect(read(".claude-plugin/marketplace.json")).toBe("{ \"name\": \"cello\", \"v\": 2 }\n")
    expect(read("cello/agents/builder.md")).toBe("Build.\n")
    expect(fs.existsSync(path.join(folder, "cello/commands/work.md"))).toBe(false)
    expect(read("cello/commands/mine.md")).toBe("The person's own.\n")
    expect(JSON.parse(read(OWN_FILES))).toEqual([".claude-plugin/marketplace.json", "cello/agents/builder.md"])
  })

  it("never deletes outside the folder, even when its list of files names a path that leaves it", () => {
    const outside = path.join(dir, "precious.txt")
    fs.writeFileSync(outside, "keep me\n")
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, OWN_FILES), JSON.stringify(["../../../precious.txt", outside, "cello/commands/work.md"]))
    writePluginFolder(folder, [files[0]!])
    expect(fs.readFileSync(outside, "utf8")).toBe("keep me\n")
  })

  it("replaces a symlink in its place with the file, leaving what the link pointed at alone", () => {
    const target = path.join(dir, "elsewhere.md")
    fs.writeFileSync(target, "not Cello's\n")
    fs.mkdirSync(path.join(folder, "cello/commands"), { recursive: true })
    fs.symlinkSync(target, path.join(folder, "cello/commands/work.md"))
    writePluginFolder(folder, files)
    expect(fs.lstatSync(path.join(folder, "cello/commands/work.md")).isSymbolicLink()).toBe(false)
    expect(read("cello/commands/work.md")).toBe("Work.\n")
    expect(fs.readFileSync(target, "utf8")).toBe("not Cello's\n")
  })

  it("refuses to write through a symlinked folder inside the plugin folder, leaving where it points alone", () => {
    const elsewhere = path.join(dir, "elsewhere")
    fs.mkdirSync(path.join(elsewhere, "commands"), { recursive: true })
    fs.writeFileSync(path.join(elsewhere, "commands", "work.md"), "not Cello's\n")
    fs.mkdirSync(folder, { recursive: true })
    fs.symlinkSync(elsewhere, path.join(folder, "cello"))
    expect(() => writePluginFolder(folder, files)).toThrow(`${path.join(folder, "cello")} is a symlink; Cello only writes real folders inside ${folder}`)
    expect(fs.readFileSync(path.join(elsewhere, "commands", "work.md"), "utf8")).toBe("not Cello's\n")
  })

  it("never removes a file it wrote earlier through a symlinked folder", () => {
    writePluginFolder(folder, files)
    const elsewhere = path.join(dir, "elsewhere")
    fs.mkdirSync(path.join(elsewhere, "commands"), { recursive: true })
    fs.writeFileSync(path.join(elsewhere, "commands", "work.md"), "not Cello's\n")
    fs.rmSync(path.join(folder, "cello"), { recursive: true })
    fs.symlinkSync(elsewhere, path.join(folder, "cello"))
    writePluginFolder(folder, [files[0]!])
    expect(fs.readFileSync(path.join(elsewhere, "commands", "work.md"), "utf8")).toBe("not Cello's\n")
  })

  it("works when the plugin folder itself is a symlink (dotfiles)", () => {
    const real = path.join(dir, "dotfiles", "claude-plugin")
    fs.mkdirSync(real, { recursive: true })
    fs.mkdirSync(path.dirname(folder), { recursive: true })
    fs.symlinkSync(real, folder)
    expect(writePluginFolder(folder, files)).toEqual({ changed: true })
    expect(fs.readFileSync(path.join(real, "cello/commands/work.md"), "utf8")).toBe("Work.\n")
  })

  it("skips a folder named in its list of files instead of failing on it", () => {
    fs.mkdirSync(path.join(folder, "cello", "commands"), { recursive: true })
    fs.writeFileSync(path.join(folder, OWN_FILES), JSON.stringify(["cello/commands", "cello"]))
    expect(writePluginFolder(folder, [files[0]!])).toEqual({ changed: true })
    expect(fs.existsSync(path.join(folder, "cello", "commands"))).toBe(true)
    expect(writePluginFolder(folder, [files[0]!])).toEqual({ changed: false })
  })

  it("refuses a file path that would leave the folder", () => {
    expect(() => writePluginFolder(folder, [{ path: "../escape.md", text: "x" }])).toThrow("outside")
    expect(fs.existsSync(path.join(folder, "..", "escape.md"))).toBe(false)
  })
})

// ── kept current by every command (CEL-214) ─────────────────────────────────────────────────────

describe("refreshPluginFolder", () => {
  let dir = ""
  let folder = ""
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-plugin-refresh-")))
    folder = path.join(dir, "share", "cello", "claude-plugin")
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const PLUGIN_JSON = "cello/.claude-plugin/plugin.json"
  /** A plugin of version `version`; `body` is the one file that changes between builds of it. */
  const plugin = (version: string, body = "Work.\n") => [
    { path: PLUGIN_JSON, text: `${JSON.stringify({ name: "cello", version })}\n` },
    { path: "cello/commands/work.md", text: body },
  ]
  const read = (p: string) => fs.readFileSync(path.join(folder, p), "utf8")
  /** Every file under the temp folder with its modification time: a refresh that wrote anything shows. */
  const snapshot = () => {
    const out: Record<string, number> = {}
    const walk = (d: string) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name)
        if (entry.isDirectory()) walk(full)
        else out[path.relative(dir, full)] = fs.statSync(full).mtimeMs
      }
    }
    walk(dir)
    return out
  }

  it("a folder Cello never installed is left alone: nothing is created", () => {
    expect(refreshPluginFolder(folder, plugin("0.8.0"))).toBe("not-installed")
    expect(fs.existsSync(folder)).toBe(false)
    // A folder that is somebody else's (no list of what Cello wrote) isn't Cello's to rewrite either.
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, "mine.md"), "mine\n")
    expect(refreshPluginFolder(folder, plugin("0.8.0"))).toBe("not-installed")
    expect(fs.readdirSync(folder)).toEqual(["mine.md"])
  })

  it("an older install is brought up to date: new files written, files it wrote that are gone removed", () => {
    writePluginFolder(folder, [...plugin("0.4.17", "Old.\n"), { path: "cello/commands/gone.md", text: "Gone.\n" }])
    expect(refreshPluginFolder(folder, plugin("0.8.0"))).toBe("updated")
    expect(read("cello/commands/work.md")).toBe("Work.\n")
    expect(JSON.parse(read(PLUGIN_JSON)).version).toBe("0.8.0")
    expect(fs.existsSync(path.join(folder, "cello/commands/gone.md"))).toBe(false)
  })

  // A dev build in a worktree and the release carry one version with different text: they must not take turns
  // rewriting the folder. `cello install claude` is what puts a same-version build's text in.
  it("the same version with different content is left alone, not rewritten (builds of one version don't undo each other)", () => {
    writePluginFolder(folder, plugin("0.8.0", "Before.\n"))
    const before = snapshot()
    expect(refreshPluginFolder(folder, plugin("0.8.0", "After.\n"))).toBe("current")
    expect(snapshot()).toEqual(before)
    expect(read("cello/commands/work.md")).toBe("Before.\n")
  })

  it("the same version with a file of the manifest missing is healed", () => {
    writePluginFolder(folder, plugin("0.8.0", "Mine.\n"))
    fs.rmSync(path.join(folder, "cello/commands/work.md"))
    expect(refreshPluginFolder(folder, plugin("0.8.0", "Mine.\n"))).toBe("updated")
    expect(read("cello/commands/work.md")).toBe("Mine.\n")
    // Once it's whole, a refresh writes nothing again.
    expect(refreshPluginFolder(folder, plugin("0.8.0", "Mine.\n"))).toBe("current")
  })

  it("an up-to-date folder is current, and nothing on disk is written", () => {
    writePluginFolder(folder, plugin("0.8.0"))
    for (const p of Object.keys(snapshot())) fs.utimesSync(path.join(dir, p), new Date(0), new Date(0))
    expect(refreshPluginFolder(folder, plugin("0.8.0"))).toBe("current")
    expect(Object.values(snapshot()).every((mtime) => mtime === 0)).toBe(true)
  })

  it("a folder of a newer version is never downgraded by an older Cello", () => {
    writePluginFolder(folder, plugin("0.9.0", "Newer.\n"))
    const before = snapshot()
    expect(refreshPluginFolder(folder, plugin("0.8.0", "Older.\n"))).toBe("newer")
    expect(snapshot()).toEqual(before)
    expect(read("cello/commands/work.md")).toBe("Newer.\n")
    // A prerelease of that version is older than the release, so it doesn't downgrade it either.
    expect(refreshPluginFolder(folder, plugin("0.9.0-beta.1", "Beta.\n"))).toBe("newer")
  })

  // plugin.json carries the version, and a folder that says the new version is "current" to the next refresh: so
  // it's written after every other file (and the list of files after it), and a refresh that dies half way
  // leaves the old version behind, which heals.
  it("a refresh that fails half way never leaves the new version stamped: the next one heals the folder", () => {
    const withAgent = (version: string, body: string) => [
      { path: PLUGIN_JSON, text: `${JSON.stringify({ name: "cello", version })}\n` },
      { path: "cello/agents/builder.md", text: `Builder ${body}.\n` },
      { path: "cello/commands/work.md", text: `Work ${body}.\n` },
    ]
    writePluginFolder(folder, withAgent("0.4.17", "old"))
    const agents = path.join(folder, "cello", "agents")
    fs.chmodSync(agents, 0o555)
    try {
      expect(refreshPluginFolder(folder, withAgent("0.8.0", "new"))).toBe("failed")
      expect(JSON.parse(read(PLUGIN_JSON)).version).toBe("0.4.17")
    } finally {
      fs.chmodSync(agents, 0o755)
    }
    expect(refreshPluginFolder(folder, withAgent("0.8.0", "new"))).toBe("updated")
    expect(read("cello/agents/builder.md")).toBe("Builder new.\n")
    expect(read("cello/commands/work.md")).toBe("Work new.\n")
    expect(JSON.parse(read(PLUGIN_JSON)).version).toBe("0.8.0")
    expect(refreshPluginFolder(folder, withAgent("0.8.0", "new"))).toBe("current")
  })

  it("an install whose version can't be read counts as older and is rewritten", () => {
    writePluginFolder(folder, [{ path: PLUGIN_JSON, text: "not json" }, { path: "cello/commands/work.md", text: "Old.\n" }])
    expect(refreshPluginFolder(folder, plugin("0.8.0"))).toBe("updated")
    expect(read("cello/commands/work.md")).toBe("Work.\n")
  })

  it("inside a folder it must stay out of (Cello's data folder) it fails quietly and touches nothing", () => {
    writePluginFolder(folder, plugin("0.4.17", "Old.\n"))
    const before = snapshot()
    expect(refreshPluginFolder(folder, plugin("0.8.0"), { keepOut: [path.join(dir, "share")] })).toBe("failed")
    expect(snapshot()).toEqual(before)
  })

  it("through a symlinked subfolder it fails quietly, and what the link points at is left alone", () => {
    writePluginFolder(folder, plugin("0.4.17", "Old.\n"))
    const elsewhere = path.join(dir, "elsewhere")
    fs.mkdirSync(path.join(elsewhere, "commands"), { recursive: true })
    fs.writeFileSync(path.join(elsewhere, "commands", "work.md"), "not Cello's\n")
    fs.rmSync(path.join(folder, "cello"), { recursive: true })
    fs.symlinkSync(elsewhere, path.join(folder, "cello"))
    expect(refreshPluginFolder(folder, plugin("0.8.0"))).toBe("failed")
    expect(fs.readFileSync(path.join(elsewhere, "commands", "work.md"), "utf8")).toBe("not Cello's\n")
  })

  it("never throws: a folder it can't write is a failure", () => {
    writePluginFolder(folder, plugin("0.4.17", "Old.\n"))
    const commands = path.join(folder, "cello", "commands")
    fs.chmodSync(commands, 0o555)
    try {
      expect(refreshPluginFolder(folder, plugin("0.8.0"))).toBe("failed")
      expect(read("cello/commands/work.md")).toBe("Old.\n")
    } finally {
      fs.chmodSync(commands, 0o755)
    }
  })
})
