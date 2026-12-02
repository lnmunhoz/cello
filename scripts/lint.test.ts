import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { lintGroups, SKIPPED } from "./lint.ts"

const made: string[] = []
const tree = (files: ReadonlyArray<string>) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cello-lint-"))
  made.push(root)
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), "")
  }
  return root
}

afterEach(() => {
  for (const root of made.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe("lintGroups", () => {
  it("skips exactly the top-level folders oxlint.config.ts ignores", () => {
    expect([...SKIPPED].sort()).toEqual([".cello", "art", "coverage", "node_modules", "playwright-report", "release", "spikes", "test-results"])
  })

  it("lints each package and app alone, every other folder whole, and the root's files together", () => {
    const root = tree(["apps/web/src/a.ts", "packages/ui/src/b.tsx", "scripts/c.ts", "spikes/d.ts", "docs/readme.md", "x.config.ts"])
    expect(lintGroups(root)).toEqual([["apps/web"], ["packages/ui"], ["scripts"], ["x.config.ts"]])
  })

  it("fails on a source file directly in apps/ or packages/, which no group would lint", () => {
    expect(() => lintGroups(tree(["apps/web/src/a.ts", "apps/stray.ts"]))).toThrow("apps/stray.ts")
    expect(() => lintGroups(tree(["packages/loose.tsx"]))).toThrow("packages/loose.tsx")
  })
})
