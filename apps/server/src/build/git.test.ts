// A build's commit and the changes since the previous build, read from a real temp git repository.
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { APP_VERSION } from "@cello/release/version"
import { afterAll, describe, expect, it } from "vitest"
import { buildCommit, commitOf, commitsBetween, isCommit, logBetween, subjectsBetween, webBuildStamp } from "./git.ts"

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-build-git-")))
afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}
const commit = (cwd: string, message: string) => {
  git(cwd, "commit", "-q", "--allow-empty", "-m", message)
  return git(cwd, "rev-parse", "--short", "HEAD")
}

const repo = path.join(base, "cello")
const outside = path.join(base, "outside")
fs.mkdirSync(repo)
fs.mkdirSync(outside)
git(repo, "init", "-q", "-b", "main")
const first = commit(repo, "init")
git(repo, "checkout", "-q", "-b", "feature")
commit(repo, "wip: inside the branch")
git(repo, "checkout", "-q", "main")
git(repo, "merge", "-q", "--no-ff", "feature", "-m", "merge: the reload bar (CEL-37)")
const last = commit(repo, "docs: what each column means")

describe("a build's commit", () => {
  it("is the checkout's short HEAD, or null outside one", () => {
    expect(commitOf(repo)).toBe(last)
    expect(commitOf(outside)).toBeNull()
  })

  it("is CELLO_BUILD_COMMIT when set, for builds outside a checkout (Docker)", () => {
    expect(buildCommit({ CELLO_BUILD_COMMIT: "aaaaaaa" }, repo)).toBe("aaaaaaa")
    expect(buildCommit({}, repo)).toBe(last)
    expect(buildCommit({ CELLO_BUILD_COMMIT: " " }, outside)).toBeNull()
  })

  it("ignores a CELLO_BUILD_COMMIT that isn't a commit hash, so it never reaches git as an option", () => {
    expect(buildCommit({ CELLO_BUILD_COMMIT: "--output=/tmp/x" }, repo)).toBe(last)
    expect(buildCommit({ CELLO_BUILD_COMMIT: "main" }, outside)).toBeNull()
  })
})

describe("the changes since the previous build", () => {
  it("are the first-parent subjects, newest first: merges, not the commits inside them", () => {
    expect(subjectsBetween(repo, first, last)).toEqual(["docs: what each column means", "merge: the reload bar (CEL-37)"])
  })

  it("are empty when git can't tell (an unknown commit, no checkout)", () => {
    expect(subjectsBetween(repo, "0000000", last)).toEqual([])
    expect(subjectsBetween(outside, first, last)).toEqual([])
  })

  it("tell nothing in between (empty) from git not knowing (null), for the build history (CEL-50)", () => {
    expect(commitsBetween(repo, last, last)).toEqual([])
    expect(commitsBetween(repo, first, last)).toEqual(["docs: what each column means", "merge: the reload bar (CEL-37)"])
    expect(commitsBetween(repo, "0000000", last)).toBeNull()
    expect(commitsBetween(outside, first, last)).toBeNull()
    expect(commitsBetween(repo, "--output=/tmp/cello-x", last)).toBeNull()
  })

  it("are empty for anything that isn't a commit hash (a build.json written by hand), without running git on it", () => {
    expect(subjectsBetween(repo, "--output=/tmp/cello-x", last)).toEqual([])
    expect(subjectsBetween(repo, first, "HEAD; rm -rf /")).toEqual([])
    expect(isCommit("c602f25")).toBe(true)
    expect(isCommit("C602F25")).toBe(false)
    expect(isCommit("c602f2")).toBe(false)
  })
})

describe("the changes since the previous build, from a stored log (CEL-251)", () => {
  // What docker/server.Dockerfile stores in the image, which has no .git.
  const log = git(repo, "log", "--first-parent", "--format=%H%x09%s")

  it("are what git says for the same commits, short hashes included", () => {
    expect(logBetween(log, first, last)).toEqual(commitsBetween(repo, first, last))
    expect(logBetween(log, last, last)).toEqual([])
  })

  it("are null when the log doesn't hold both commits, or they're the wrong way round", () => {
    expect(logBetween(log, "0000000", last)).toBeNull()
    expect(logBetween(log, last, first)).toBeNull()
    expect(logBetween("", first, last)).toBeNull()
    expect(logBetween(log, "--output=/tmp/x", last)).toBeNull()
  })

  it("stop at the limit", () => {
    expect(logBetween(log, first, last, 1)).toEqual(["docs: what each column means"])
  })
})

describe("a new web build's stamp", () => {
  const now = 1_763_230_740_000

  it("lists what changed since the previous build in the same folder", () => {
    const previous = { version: APP_VERSION, commit: first, builtAt: 1, changes: [] }
    expect(webBuildStamp({ dir: repo, env: {}, previous, now })).toEqual({
      version: APP_VERSION,
      commit: last,
      builtAt: now,
      changes: ["docs: what each column means", "merge: the reload bar (CEL-37)"],
    })
  })

  it("keeps the previous build's list when rebuilt at the same commit, and has none for a first build", () => {
    const previous = { version: APP_VERSION, commit: last, builtAt: 1, changes: ["merge: the reload bar (CEL-37)"] }
    expect(webBuildStamp({ dir: repo, env: {}, previous, now }).changes).toEqual(["merge: the reload bar (CEL-37)"])
    expect(webBuildStamp({ dir: repo, env: {}, previous: null, now }).changes).toEqual([])
    expect(webBuildStamp({ dir: outside, env: {}, previous, now })).toMatchObject({ commit: null, changes: [] })
  })
})
