// The release's last step: back up the live board, put the staged build live, restart the background service.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { BOX_UPDATE_COMMANDS } from "../../packages/host/src/endpoint.ts"
import { boardOf, deploy, installStaged, liveBinaryProblem, stagedProblem } from "./deploy.ts"

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-release-deploy-")))
afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

describe("liveBinaryProblem", () => {
  const built = "/Users/l/projects/cello/apps/cli/dist/cello"

  it("is fine when the cello on PATH is this checkout's build (through the ~/.local/bin symlink)", () => {
    expect(liveBinaryProblem({ live: built, built })).toBeNull()
  })

  it("refuses when it isn't: the restart would run another build", () => {
    expect(liveBinaryProblem({ live: "/opt/cello/cello", built })).toBe(
      `The cello on your PATH (/opt/cello/cello) isn't this checkout's build (${built}), so a restart wouldn't run the release. Deploy by hand: cello backup, then cello service restart with the cello you want the service to run.`,
    )
    expect(liveBinaryProblem({ live: null, built })).toMatch(/No cello on your PATH/)
  })
})

describe("installStaged", () => {
  it("renames the staged build over the live one in one step, so the live file is never half written", () => {
    const dir = path.join(base, "install")
    fs.mkdirSync(path.join(dir, "release/stage"), { recursive: true })
    fs.mkdirSync(path.join(dir, "apps/cli/dist"), { recursive: true })
    const staged = path.join(dir, "release/stage/cello")
    const live = path.join(dir, "apps/cli/dist/cello")
    fs.writeFileSync(live, "old build")
    fs.writeFileSync(staged, "new build", { mode: 0o755 })
    const stagedInode = fs.statSync(staged).ino
    installStaged(staged, live)
    expect(fs.readFileSync(live, "utf8")).toBe("new build")
    expect(fs.statSync(live).mode & 0o111).not.toBe(0)
    expect(fs.statSync(live).ino).toBe(stagedInode) // the staged file itself, renamed: never rewritten in place
    expect(fs.existsSync(staged)).toBe(false)
  })

  it("refuses when there's no staged build", () => {
    expect(() => installStaged(path.join(base, "nope/cello"), path.join(base, "live"))).toThrow(
      /No staged build at .*nope\/cello: the release's build didn't run or was moved/,
    )
  })
})

describe("stagedProblem", () => {
  const dir = path.join(base, "staged")
  fs.mkdirSync(dir, { recursive: true })
  const staged = path.join(dir, "cello")
  fs.writeFileSync(staged, "binary", { mode: 0o755 })
  const truncated = path.join(dir, "truncated")
  fs.writeFileSync(truncated, "half", { mode: 0o644 }) // what bun build --compile leaves when the disk fills
  const head = "c28d394aaaabbbbccccddddeeeeffff00001111"
  const facts = { staged, version: "0.3.1", head, tagOnOrigin: true }
  const probe = () => "cello v0.3.1 (build c28d394)"

  it("accepts the release's own build: executable, its version and HEAD's commit, its tag on origin", () => {
    expect(stagedProblem(facts, probe)).toBeNull()
  })

  it("accepts a preview release's build (CEL-140), and tells it from the release it previews", () => {
    const beta = { ...facts, version: "0.6.0-beta.1" }
    expect(stagedProblem(beta, () => "cello v0.6.0-beta.1 (build c28d394)")).toBeNull()
    expect(stagedProblem(beta, () => "cello v0.6.0 (build c28d394)")).toMatch(/not 0\.6\.0-beta\.1 built from c28d394/)
    expect(stagedProblem({ ...facts, version: "0.6.0" }, () => "cello v0.6.0-beta.1 (build c28d394)")).toMatch(/not 0\.6\.0 built from/)
  })

  it("refuses a missing or non-executable (truncated) staged file", () => {
    expect(stagedProblem({ ...facts, staged: path.join(dir, "nope") }, probe)).toMatch(/No staged build at .*nope: the release's build didn't run or was moved/)
    expect(stagedProblem({ ...facts, staged: truncated }, probe)).toMatch(/isn't executable: a build that didn't finish \(a full disk\?\)/)
  })

  it("refuses a build that doesn't run, or says another version or commit: a discarded release's leftover", () => {
    expect(stagedProblem(facts, () => null)).toMatch(/doesn't run \(--version failed\)/)
    expect(stagedProblem(facts, () => "cello v0.3.0 (build c28d394)")).toMatch(
      /says cello v0\.3\.0 \(build c28d394\), not 0\.3\.1 built from c28d394: it isn't this release's build/,
    )
    expect(stagedProblem(facts, () => "cello v0.3.1 (build 1234567)")).toMatch(/not 0\.3\.1 built from c28d394/)
  })

  it("refuses unless v<version> is on origin, and when it can't tell", () => {
    expect(stagedProblem({ ...facts, tagOnOrigin: false }, probe)).toMatch(/v0\.3\.1 isn't on origin: only a pushed release deploys/)
    expect(stagedProblem({ ...facts, tagOnOrigin: null }, probe)).toMatch(/Can't tell whether v0\.3\.1 is on origin \(git ls-remote failed\)/)
  })
})

describe("deploy", () => {
  const plan = { live: "/b/cello", built: "/b/cello", staged: "/s/cello", version: "0.3.1", head: "c28d394ffff", tagOnOrigin: true, board: null }
  const recorder = (fail: (step: string) => number = () => 0) => {
    const ran: string[] = []
    return {
      ran,
      run: (cmd: ReadonlyArray<string>) => {
        ran.push(cmd.join(" "))
        return fail(cmd.join(" "))
      },
      install: (staged: string, live: string) => {
        ran.push(`install ${staged} -> ${live}`)
      },
      probe: () => "cello v0.3.1 (build c28d394)",
    }
  }
  // The staged file's own checks (exists, executable) are stagedProblem's tests; here it's taken as there.
  const okStaged = { exists: () => true, isExecutable: () => true }

  it("backs up with the old cello first, then puts the staged build live, then restarts the service", () => {
    const r = recorder()
    expect(deploy(plan, r.run, r.install, r.probe, okStaged)).toEqual(["The staged cello is live and the service restarted on it."])
    expect(r.ran).toEqual(["cello backup", "install /s/cello -> /b/cello", "cello service restart"])
  })

  // After the move to the box the Mac's service is uninstalled, so a restart would fail; the box updates by hand.
  it("with a board on another machine: backs up, puts this Mac's cello live, restarts nothing, and says how to update the box", () => {
    const r = recorder()
    expect(deploy({ ...plan, board: "https://cello.box" }, r.run, r.install, r.probe, okStaged)).toEqual([
      "This Mac's cello is live. The board is at https://cello.box, so there's no service here to restart.",
      "Update the box before using this cello against it (docs/self-hosting.md, \"Update the box\"); on the box:",
      ...BOX_UPDATE_COMMANDS.map((command) => `  ${command}`),
    ])
    expect(r.ran).toEqual(["cello backup", "install /s/cello -> /b/cello"])
  })

  it("never puts the build live or restarts without a backup", () => {
    const r = recorder(() => 1)
    expect(() => deploy(plan, r.run, r.install, r.probe, okStaged)).toThrow(
      /cello backup failed \(exit 1\): the live cello and server weren't touched\. Deploy again once it works: bun scripts\/release\/deploy\.ts/,
    )
    expect(r.ran).toEqual(["cello backup"])
  })

  it("says a failed restart leaves the release out and where to look", () => {
    const r = recorder((step) => (step.includes("restart") ? 1 : 0))
    expect(() => deploy(plan, r.run, r.install, r.probe, okStaged)).toThrow(
      /cello service restart failed \(exit 1\)\. The release is out and its cello is in place; the live server isn't on it yet: cello service status says why/,
    )
  })

  it("checks the staged build before the backup: a leftover from a discarded release touches nothing", () => {
    const r = recorder()
    expect(() => deploy(plan, r.run, r.install, () => "cello v0.3.1 (build 0000000)", okStaged)).toThrow(/isn't this release's build/)
    expect(r.ran).toEqual([])
    expect(() => deploy({ ...plan, tagOnOrigin: false }, r.run, r.install, r.probe, okStaged)).toThrow(/isn't on origin/)
    expect(r.ran).toEqual([])
  })

  it("touches nothing when the live binary isn't this build", () => {
    const r = recorder()
    expect(() => deploy({ ...plan, live: "/x/cello" }, r.run, r.install, r.probe, okStaged)).toThrow(/isn't this checkout's build/)
    expect(r.ran).toEqual([])
  })
})

describe("boardOf", () => {
  const config = (url: string) => () => ({ text: JSON.stringify({ url, token: "t" }), mode: 0o100600 })

  it("is the board the CLI uses when it's on another machine, by the CLI's own rules; null for this Mac's", () => {
    expect(boardOf({ HOME: "/h" }, () => undefined)).toBeNull()
    expect(boardOf({ HOME: "/h" }, config("http://127.0.0.1:4800"))).toBe("http://127.0.0.1:4800")
    expect(boardOf({ HOME: "/h", CELLO_URL: "http://127.0.0.1:4801", CELLO_TOKEN: "t" }, () => undefined)).toBe("http://127.0.0.1:4801")
    expect(boardOf({ HOME: "/h", CELLO_PORT: "4748" }, config("http://127.0.0.1:4800"))).toBeNull()
  })
})

describe("BOX_UPDATE_COMMANDS", () => {
  // The deploy and the CLI's version check print them; the doc must say the same.
  it("are docs/self-hosting.md's update steps, in order", () => {
    const doc = fs.readFileSync(path.join(import.meta.dirname, "../../docs/self-hosting.md"), "utf8")
    expect(doc).toContain(BOX_UPDATE_COMMANDS.join("\n"))
  })
})
