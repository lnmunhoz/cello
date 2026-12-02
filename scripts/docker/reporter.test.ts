// The runner keeps e2e-progress.json current in the run folder (CEL-134).
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { progressReporter, type ReporterDeps, writeAtomically } from "./reporter.ts"

/** The files written. */
const harness = () => {
  const files = new Map<string, string>()
  const deps: ReporterDeps = { write: (file, text) => void files.set(file, text) }
  return { deps, files }
}

const pass = (n: number) => `  ✓   ${n} e2e/a.spec.ts:${n}:1 › test ${n} (1s)`

describe("writeAtomically", () => {
  it("writes the file whole, and replaces a link at its name instead of writing through it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cel134-write-"))
    try {
      const file = path.join(dir, "e2e-progress.json")
      writeAtomically(file, "{\"a\":1}\n")
      expect(fs.readFileSync(file, "utf8")).toBe("{\"a\":1}\n")
      const elsewhere = path.join(dir, "elsewhere.txt")
      fs.writeFileSync(elsewhere, "keep me")
      fs.rmSync(file)
      fs.symlinkSync(elsewhere, file)
      writeAtomically(file, "{\"a\":2}\n")
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(false)
      expect(fs.readFileSync(file, "utf8")).toBe("{\"a\":2}\n")
      expect(fs.readFileSync(elsewhere, "utf8")).toBe("keep me")
      expect(fs.readdirSync(dir).sort()).toEqual(["e2e-progress.json", "elsewhere.txt"])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("progressReporter", () => {
  it("writes e2e-progress.json in the run folder on every change", () => {
    const h = harness()
    const reporter = progressReporter("/repo/test-results/docker/run-1", h.deps)
    reporter.line("== web-e2e")
    reporter.line("noise that changes nothing")
    reporter.line(pass(1))
    expect(JSON.parse(h.files.get("/repo/test-results/docker/run-1/e2e-progress.json")!)).toMatchObject({ stage: "web-e2e", passed: 1, done: false })
  })

  it("finish: the last progress, done, written", () => {
    const h = harness()
    const reporter = progressReporter("/run", h.deps)
    reporter.line("== web-e2e")
    reporter.finish({ exit: 1, signalled: false })
    expect(JSON.parse(h.files.get("/run/e2e-progress.json")!)).toMatchObject({ done: true, outcome: "failed" })
    expect(reporter.progress).toMatchObject({ done: true, outcome: "failed" })
  })
})
