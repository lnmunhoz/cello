// CEL-41: `cello init` makes the git repo it runs in a Cello project, against a real server and temp
// repos: the main checkout's path (also from a linked worktree), a name from the folder and a free key
// unless given, nothing changed when the repo is already linked. --agents-md appends docs/cli.md's section between markers and
// brings it up to date on later runs, an old unmarked Cello section included (CEL-61).
import * as fs from "node:fs"
import * as path from "node:path"
import { newCommandId } from "@cello/client/client"
import { startServer, tempDataDir } from "@cello/server/testing/servers"
import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import { connect } from "../../../server/test/integration/harness.ts"
import { AGENTS_END, agentsBlock, agentsSection } from "../../src/agentsMd.ts"
import { GUIDE } from "../../src/guide.ts"
import { cello, gitRepo } from "./cli.ts"

/** docs/cli.md's section for project `key`, between the markers it sits in in a repo's file. */
const marked = (key: string) => agentsBlock(agentsSection(GUIDE, key))

const SESSION = "2fd0505c-417a-4167-acfe-2d66080fcae0"
const claude = { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_PID: String(process.pid) }

const git = (cwd: string, ...args: string[]) => {
  const result = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

/** A server with nothing in it but its first workspace, and a temp HOME. */
const setup = Effect.gen(function* () {
  const dataDir = yield* tempDataDir
  const { port } = yield* startServer(dataDir)
  const human = yield* connect(port)
  const home = path.join(dataDir, "home")
  // The testing report (CEL-89) has its own tests (profile.test.ts); here `init` runs without it, so the
  // output is the project and the setup steps only.
  const agent = (cwd: string) => {
    const run = cello({ port, env: { ...claude, HOME: home }, cwd })
    return (...args: string[]) => run(...args, ...(args[0] === "init" ? ["--skip-detect"] : []))
  }
  const projects = Effect.map(human["snapshot.get"]({}), (s) => s.projects)
  return { port, dataDir, home, human, agent, projects, url: (key: string) => `http://127.0.0.1:${port}/${key}` }
})

describe("cello init", () => {
  it.live("creates the project for a fresh repo: the folder's name, a key from it, the repo's path; context then works", () =>
    Effect.gen(function* () {
      const { dataDir, agent, projects, url } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      expect(yield* agent(path.join(repo, "src"))("init")).toEqual({
        out: [`Created project CEL · cello for ${repo} (tasks CEL-1, CEL-2, …)`, url("CEL")].join("\n"),
        failure: null,
      })
      expect(yield* projects).toMatchObject([{ key: "CEL", name: "cello", repoPath: repo }])
      expect((yield* agent(repo)("context")).out).toContain(`Project   CEL · cello · ${repo}`)
    }).pipe(Effect.scoped))

  it.live("--name and --key choose them; --json prints the project", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "thai")
      const printed = yield* agent(repo)("init", "--name", "Thai Lookup", "--key", "thai", "--json")
      expect(printed.failure).toBeNull()
      expect(JSON.parse(printed.out)).toMatchObject({
        created: true,
        project: { key: "THAI", name: "Thai Lookup", repoPath: repo },
        agentsMd: null,
      })
    }).pipe(Effect.scoped))

  it.live("an already linked repo: says so and changes nothing", () =>
    Effect.gen(function* () {
      const { dataDir, agent, projects, url } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      yield* agent(repo)("init")
      const before = yield* projects
      expect(yield* agent(repo)("init", "--key", "OTHER", "--name", "Other")).toEqual({
        out: [
          `This repo is already project CEL · cello (${repo}); the project itself is unchanged. --key and --name only apply to a new project.`,
          url("CEL"),
        ].join("\n"),
        failure: null,
      })
      expect((yield* agent(repo)("init", "--workspace", "Work")).out).toContain("the project itself is unchanged. --workspace only applies to a new project.")
      expect(yield* projects).toEqual(before)
    }).pipe(Effect.scoped))

  it.live("from a linked worktree, the project gets the main checkout's path and name", () =>
    Effect.gen(function* () {
      const { dataDir, agent, projects } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
      const worktree = path.join(dataDir, "agent-a686")
      git(repo, "worktree", "add", "-q", worktree)
      expect((yield* agent(worktree)("init")).failure).toBeNull()
      expect(yield* projects).toMatchObject([{ key: "CEL", name: "cello", repoPath: repo }])
      expect((yield* agent(repo)("init")).out).toContain("This repo is already project CEL")
    }).pipe(Effect.scoped))

  it.live("a taken --key is refused with the project that has it; without --key, a free one is picked", () =>
    Effect.gen(function* () {
      const { dataDir, human, agent, projects, url } = yield* setup
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Celery", key: "CEL" })
      const repo = gitRepo(dataDir, "cello")
      expect(yield* agent(repo)("init", "--key", "cel")).toEqual({
        out: "",
        failure: "The key CEL is taken by Celery. Pick another with --key, or leave --key out and Cello picks a free one.",
      })
      expect((yield* agent(repo)("init", "--key", "1X")).failure).toBe(
        "--key 1X won't do: a key must be 2 to 10 letters or digits, starting with a letter.",
      )
      expect((yield* agent(repo)("init", "--key", "builds")).failure).toBe(
        "--key builds won't do: a key can't be BUILDS, the address of Cello's Builds page (/builds).",
      )
      expect((yield* projects).map((p) => p.key)).toEqual(["CEL"])
      expect((yield* agent(repo)("init")).out).toBe([`Created project CELL · cello for ${repo} (tasks CELL-1, CELL-2, …)`, url("CELL")].join("\n"))
    }).pipe(Effect.scoped))

  it.live("a project made with another spelling of this repo is found, not duplicated: a trailing /, a symlink, a subfolder", () =>
    Effect.gen(function* () {
      const { dataDir, human, agent, projects } = yield* setup
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      const alias = path.join(dataDir, "alias")
      fs.symlinkSync(dataDir, alias)
      const spellings = {
        trailing: (repo: string) => `${repo}/`,
        symlinked: (repo: string) => path.join(alias, path.basename(repo)),
        subfolder: (repo: string) => path.join(repo, "src"),
      }
      for (const [name, spell] of Object.entries(spellings)) {
        const repo = gitRepo(dataDir, name)
        yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name, repoPath: spell(repo) })
        expect((yield* agent(repo)("init")).out, name).toContain(`This repo is already project `)
      }
      expect((yield* projects).map((p) => p.name)).toEqual(Object.keys(spellings))
    }).pipe(Effect.scoped))

  it.live("a repo whose project was archived is refused, naming that project", () =>
    Effect.gen(function* () {
      const { dataDir, human, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const workspaceId = (yield* human["snapshot.get"]({})).workspaces[0]!.id
      const { result } = yield* human["project.create"]({ commandId: newCommandId(), workspaceId, name: "Old Cello", key: "OLD", repoPath: repo })
      yield* human["project.archive"]({ commandId: newCommandId(), id: result.id })
      expect((yield* agent(repo)("init")).failure).toBe(
        `${repo} is already used by Old Cello (archived), so it can't be linked again. Ask the human what to do with it.`,
      )
    }).pipe(Effect.scoped))

  it.live("--workspace picks a workspace by name; an unknown one lists the real names", () =>
    Effect.gen(function* () {
      const { dataDir, human, agent } = yield* setup
      const { result: work } = yield* human["workspace.create"]({ commandId: newCommandId(), name: "Work" })
      const repo = gitRepo(dataDir, "cello")
      expect((yield* agent(repo)("init", "--workspace", "Nope")).failure).toBe('No workspace named "Nope". Workspaces: Personal, Work.')
      expect((yield* agent(repo)("init", "--workspace", "work")).failure).toBeNull()
      const created = yield* human["whoami"]({ project: { repoPath: repo } })
      expect(created.project).toMatchObject({ key: "CEL", workspaceId: work.id })
    }).pipe(Effect.scoped))

  it.live("outside a git repository it says so and creates nothing", () =>
    Effect.gen(function* () {
      const { dataDir, agent, projects } = yield* setup
      const folder = path.join(dataDir, "loose")
      fs.mkdirSync(folder)
      expect((yield* agent(folder)("init")).failure).toBe(
        "This folder isn't in a git repository. Run `cello init` inside the repo you want to track (`git init` first for a new one).",
      )
      expect(yield* projects).toEqual([])
    }).pipe(Effect.scoped))

  it.live("when --agents-md fails after the project was created, the output still says the project exists", () =>
    Effect.gen(function* () {
      const { dataDir, agent, url } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      // A folder where the file should be: reading it fails.
      fs.mkdirSync(path.join(repo, "AGENTS.md"))
      const text = yield* agent(repo)("init", "--agents-md")
      expect(text.out).toBe([`Created project CEL · cello for ${repo} (tasks CEL-1, CEL-2, …)`, url("CEL")].join("\n"))
      expect(text.failure).toMatch(new RegExp(`^Project CEL is set up, but the next step failed: Can't add the Cello section to ${path.join(repo, "AGENTS.md")}: `))

      // With --json the project still comes back, with the failure as `error`.
      const json = yield* agent(repo)("init", "--agents-md", "--json")
      expect(json.failure).toMatch(/^Project CEL is set up, but the next step failed: /)
      expect(JSON.parse(json.out)).toMatchObject({
        created: false,
        project: { key: "CEL", repoPath: repo },
        url: url("CEL"),
        agentsMd: null,
        error: json.failure,
      })
    }).pipe(Effect.scoped))

  it.live("--agents-md appends docs/cli.md's section to AGENTS.md between its markers, keeping what was there; again changes nothing", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "AGENTS.md")
      const original = "# Cello\n\nOur rules.\n"
      fs.writeFileSync(file, original)
      fs.writeFileSync(path.join(repo, "CLAUDE.md"), "Claude's own file.\n")
      const first = yield* agent(repo)("init", "--agents-md")
      expect(first.failure).toBeNull()
      expect(first.out).toContain(`Added the "Tracking work in Cello" section to ${file} (uncommitted).`)
      expect(fs.readFileSync(file, "utf8")).toBe(`${original}\n${marked("CEL")}\n`)
      expect(fs.readFileSync(path.join(repo, "CLAUDE.md"), "utf8")).toBe("Claude's own file.\n")

      const after = fs.readFileSync(file, "utf8")
      expect((yield* agent(repo)("init", "--agents-md")).out).toContain(`The "Tracking work in Cello" section in ${file} is already current.`)
      expect(fs.readFileSync(file, "utf8")).toBe(after)
    }).pipe(Effect.scoped))

  it.live("--agents-md brings an older marked section up to date, printing the lines that changed", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "AGENTS.md")
      const current = marked("CEL")
      // What an earlier version of Cello wrote: no copy needed.
      const older = agentsBlock(agentsSection(GUIDE, "CEL").replace("- Run `cello context` at the start of each session.", "- Claim a task before working on it."))
      fs.writeFileSync(file, `# Cello\n\n${older}\n\n## Ours\n`)
      const run = yield* agent(repo)("init", "--agents-md")
      expect(run.failure).toBeNull()
      expect(run.out.split("\n").slice(2)).toEqual([
        `Updated the "Tracking work in Cello" section in ${file} to the current text (uncommitted):`,
        "  - - Claim a task before working on it.",
        "  + - Run `cello context` at the start of each session.",
      ])
      expect(fs.readFileSync(file, "utf8")).toBe(`# Cello\n\n${current}\n\n## Ours\n`)
      expect(fs.existsSync(`${file}.bak`)).toBe(false)

      // Someone's note between the markers: rewritten too, with the old file kept and the note shown.
      const noted = `# Cello\n\n${current.replace(AGENTS_END, `- Our note: deploys go through Lucas.\n${AGENTS_END}`)}\n\n## Ours\n`
      fs.writeFileSync(file, noted)
      expect((yield* agent(repo)("init", "--agents-md")).out.split("\n").slice(2)).toEqual([
        `Updated the "Tracking work in Cello" section in ${file} to the current text (uncommitted). Its text wasn't exactly what Cello ` +
          `wrote, so the old file is kept as ${file}.bak; move any notes outside the markers. What changed:`,
        "  - - Our note: deploys go through Lucas.",
      ])
      expect(fs.readFileSync(`${file}.bak`, "utf8")).toBe(noted)
    }).pipe(Effect.scoped))

  it.live("--agents-md replaces an old section made only of earlier snippet lines, keeping a .bak; a section that isn't Cello's stays", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "AGENTS.md")
      // What `cello init --agents-md` wrote before the markers existed (8a8d6d6's snippet), untouched.
      const original = [
        "# Cello",
        "",
        "## Tracking work in Cello",
        "",
        "This repo's tasks live in Cello, project **CEL** on Lucas's board. Agents use it only through the `cello` CLI.",
        "",
        "- Run `cello context` at the start of each session.",
        "- Claim a task before working on it (`cello task claim CEL-n`), and put the key in commit messages (`fix(api): rate limit (CEL-12)`).",
        "",
        "## Ours",
        "",
        "Keep this.",
        "",
      ].join("\n")
      fs.writeFileSync(file, original)
      const run = yield* agent(repo)("init", "--agents-md")
      expect(run.failure).toBeNull()
      const lines = run.out.split("\n").slice(2)
      expect(lines[0]).toBe(
        `Replaced the old "Tracking work in Cello" section in ${file} with the current one, between cello:agents-md markers so later ` +
          `runs update it (uncommitted). Kept the old file as ${file}.bak. What changed:`,
      )
      expect(lines).toContain("  - - Claim a task before working on it (`cello task claim CEL-n`), and put the key in commit messages (`fix(api): rate limit (CEL-12)`).")
      expect(fs.readFileSync(file, "utf8")).toBe(`# Cello\n\n${marked("CEL")}\n\n## Ours\n\nKeep this.\n`)
      expect(fs.readFileSync(`${file}.bak`, "utf8")).toBe(original)
      expect((yield* agent(repo)("init", "--agents-md")).out).toContain("is already current.")

      const theirs = path.join(dataDir, "theirs")
      fs.mkdirSync(theirs)
      const other = gitRepo(theirs, "app")
      const own = "# App\n\n## Tracking work in Cello\n\nWe track work in a spreadsheet called Cello.\n"
      fs.writeFileSync(path.join(other, "AGENTS.md"), own)
      expect((yield* agent(other)("init", "--agents-md")).out).toContain(
        `${path.join(other, "AGENTS.md")} has a "Tracking work in Cello" section that isn't Cello's (it doesn't mention \`cello guide\` or ` +
          "`cello context`); left it as it is. Rename or remove it, then run this again to add Cello's.",
      )
      expect(fs.readFileSync(path.join(other, "AGENTS.md"), "utf8")).toBe(own)
    }).pipe(Effect.scoped))

  it.live("--agents-md leaves a customised section (like the Cello repo's own) as it is, showing the diff; --replace swaps it, keeping a .bak", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "AGENTS.md")
      // Snippet bullets plus the project's own rules, as the Cello repo's AGENTS.md has.
      const original = [
        "# Cello",
        "",
        "## Tracking work in Cello",
        "",
        "Cello's own backlog is the **CEL** project on Lucas's board (`cello start`, port 4747).",
        "",
        "- Run `cello context` at the start of each session.",
        "- **Feedback Lucas gives in chat is a review too.** Put it on the task as a comment, in his words.",
        "- Answer Lucas on the card with `cello task comment`. His comments come to your session by themselves.",
        "- hand finished work to Lucas **only with `cello task submit`**",
        "",
        "## Backups",
        "",
        "Keep this.",
        "",
      ].join("\n")
      fs.writeFileSync(file, original)
      const left = yield* agent(repo)("init", "--agents-md")
      expect(left.failure).toBeNull()
      const lines = left.out.split("\n").slice(2)
      expect(lines[0]).toBe(
        `${file} has its own 'Tracking work in Cello' section with lines Cello didn't write; leaving it. Run with \`--replace\` to swap ` +
          "it for Cello's (the old file is kept as .bak), or add the markers by hand. What swapping it would change:",
      )
      expect(lines).toContain("  - - **Feedback Lucas gives in chat is a review too.** Put it on the task as a comment, in his words.")
      expect(fs.readFileSync(file, "utf8")).toBe(original)
      expect(fs.existsSync(`${file}.bak`)).toBe(false)

      const json = JSON.parse((yield* agent(repo)("init", "--agents-md", "--json")).out)
      expect(json.agentsMd).toMatchObject({ file, changed: false, change: "customised", backup: null })
      expect(json.agentsMd.diff.length).toBeGreaterThan(0)

      const replaced = yield* agent(repo)("init", "--agents-md", "--replace")
      expect(replaced.out).toContain(`Replaced the old "Tracking work in Cello" section in ${file}`)
      expect(fs.readFileSync(file, "utf8")).toBe(`# Cello\n\n${marked("CEL")}\n\n## Backups\n\nKeep this.\n`)
      expect(fs.readFileSync(`${file}.bak`, "utf8")).toBe(original)
    }).pipe(Effect.scoped))

  it.live("--agents-md writes CLAUDE.md when there's no AGENTS.md, in the checkout it runs in (a worktree's own)", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
      const worktree = path.join(dataDir, "feature")
      git(repo, "worktree", "add", "-q", worktree)
      expect((yield* agent(worktree)("init", "--agents-md", "--key", "APP")).failure).toBeNull()
      expect(fs.readFileSync(path.join(worktree, "CLAUDE.md"), "utf8")).toBe(`${marked("APP")}\n`)
      expect(fs.existsSync(path.join(repo, "CLAUDE.md"))).toBe(false)
    }).pipe(Effect.scoped))
})

// CEL-214: the section `cello init --agents-md` wrote into a repo's AGENTS.md goes stale when a new Cello
// changes its text. `cello context`, the first command of a session, says so in one line, reading the file
// and never writing it.
describe("cello context flags an AGENTS.md section that is older than this cello's", () => {
  /** The line `cello context` adds, for the file it names. */
  const STALE = (file: string) =>
    `${path.basename(file).padEnd(10)}its "Tracking work in Cello" section is older than this cello's: run \`cello init --agents-md\` to bring it up to date`

  it.live("no line after `cello init --agents-md`; a changed line between the markers gets one, and `cello init --agents-md` clears it", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "AGENTS.md")
      fs.writeFileSync(file, "# Cello\n\nOur rules.\n")
      expect((yield* agent(repo)("init", "--agents-md")).failure).toBeNull()
      const fresh = yield* agent(repo)("context")
      expect(fresh.out).not.toContain("older than this cello's")

      // An older cello wrote different words between the markers.
      const written = fs.readFileSync(file, "utf8")
      const edited = written.replace("`cello guide`", "`cello guide` (the old words)")
      expect(edited).not.toBe(written)
      fs.writeFileSync(file, edited)
      const stale = yield* agent(repo)("context")
      expect(stale.failure).toBeNull()
      expect(stale.out).toContain(STALE(file))
      // Read only: the file is as it was.
      expect(fs.readFileSync(file, "utf8")).toBe(edited)
      // The line comes with the project's facts, before the comments and claims.
      expect(stale.out.indexOf(STALE(file))).toBeGreaterThan(stale.out.indexOf("Merge after approval"))
      expect(stale.out.indexOf(STALE(file))).toBeLessThan(stale.out.indexOf("Claimed by you"))

      expect((yield* agent(repo)("init", "--agents-md")).failure).toBeNull()
      expect((yield* agent(repo)("context")).out).not.toContain("older than this cello's")
    }).pipe(Effect.scoped))

  it.live("an older section from before the markers, with no lines of its own, is stale too; CLAUDE.md is named when it holds it", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "CLAUDE.md")
      fs.writeFileSync(
        file,
        "# Cello\n\n## Tracking work in Cello\n\nThis repo's tasks live in Cello, project **CEL** on Lucas's board. Agents use it only through the `cello` CLI.\n" +
          "- Run `cello context` at the start of each session.\n",
      )
      yield* agent(repo)("init")
      expect((yield* agent(repo)("context")).out).toContain(STALE(file))
    }).pipe(Effect.scoped))

  it.live("no section, a customised one, one that isn't Cello's, or no file at all: no line", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "AGENTS.md")
      yield* agent(repo)("init")
      // No file.
      expect((yield* agent(repo)("context")).out).not.toContain("older than this cello's")
      // No section.
      fs.writeFileSync(file, "# Cello\n\nOur rules.\n")
      expect((yield* agent(repo)("context")).out).not.toContain("older than this cello's")
      // One of the repo's own, with lines Cello never wrote.
      fs.writeFileSync(file, "# Cello\n\n## Tracking work in Cello\n\nRun `cello guide` first.\n\nWe also keep a spreadsheet of our own.\n")
      expect((yield* agent(repo)("context")).out).not.toContain("older than this cello's")
      // One that isn't Cello's.
      fs.writeFileSync(file, "# Cello\n\n## Tracking work in Cello\n\nWe track work in a spreadsheet.\n")
      expect((yield* agent(repo)("context")).out).not.toContain("older than this cello's")
      // Markers that don't pair: Cello won't guess, and says nothing here either.
      fs.writeFileSync(file, "# Cello\n\n<!-- cello:agents-md:start -->\nHalf a section.\n")
      expect((yield* agent(repo)("context")).failure).toBeNull()
      expect((yield* agent(repo)("context")).out).not.toContain("older than this cello's")
    }).pipe(Effect.scoped))

  it.live("--json is unchanged by it, and --project from another folder gets no line", () =>
    Effect.gen(function* () {
      const { dataDir, agent } = yield* setup
      const repo = gitRepo(dataDir, "cello")
      const file = path.join(repo, "AGENTS.md")
      yield* agent(repo)("init")
      fs.writeFileSync(file, "# Cello\n\nOur rules.\n")
      yield* agent(repo)("init", "--agents-md")
      const current = JSON.parse((yield* agent(repo)("context", "--json")).out)
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("`cello guide`", "`cello guide` (old)"))
      const stale = JSON.parse((yield* agent(repo)("context", "--json")).out)
      expect(Object.keys(stale)).toEqual(Object.keys(current))
      expect(JSON.stringify(stale)).not.toContain("older than this cello's")
      // Asked about a project by key from another folder, the repo's file isn't this folder's: no line.
      const elsewhere = path.join(dataDir, "elsewhere")
      fs.mkdirSync(elsewhere)
      expect((yield* agent(elsewhere)("context", "--project", "CEL")).out).not.toContain("older than this cello's")
    }).pipe(Effect.scoped))
})
