// Runs oxlint over the repo one directory at a time (CEL-240): `bun run lint`, `bun run lint:fix`.
//
//   bun scripts/lint.ts [oxlint args]     e.g. --fix, --quiet, -f unix
//
// Why per directory: one `oxlint .` over the whole repo crashes in the type-aware pass ("Failed to parse
// type-aware linter diagnostic payload: control character"). It depends on how much is linted at once, not
// on any one file: with the full config every directory below is fine alone, but around 540 files in one run
// is too many, and ignoring spikes/** didn't help. Seen with oxlint 1.96.0 and tsrs 7.1.0-beta.tsrs7.
// Delete this script and point the `lint` scripts at `oxlint .` when a newer oxlint or tsrs lints the whole
// repo again.
//
// oxlint runs under Bun (`bun --bun oxlint`) because this machine's Node can't load oxlint.config.ts. Every
// directory is linted even after one fails, and the exit code is non-zero when any of them was.
import * as fs from "node:fs"
import * as path from "node:path"
import config from "../oxlint.config.ts"

/** Top-level folders oxlint.config.ts ignores whole (a pattern like `spikes/**`), so there is nothing to lint in them. */
export const SKIPPED: ReadonlySet<string> = new Set(
  (config.ignorePatterns ?? []).flatMap((pattern) => /^(?:\*\*\/)?([^/*]+)\/\*\*$/.exec(pattern)?.slice(1) ?? []),
)
/** Folders whose children are linted one by one. */
const SPLIT = new Set(["apps", "packages"])
const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/

/** Whether `dir` holds a file oxlint would lint. oxlint exits 1 on a folder with none ("No files found"). */
const hasSource = (dir: string): boolean =>
  fs.readdirSync(dir, { withFileTypes: true }).some((entry) => {
    if (entry.name === "node_modules") return false
    return entry.isDirectory() ? hasSource(path.join(dir, entry.name)) : SOURCE.test(entry.name)
  })

/**
 * The folders to lint under `root`, as relative paths, plus the files that sit in the root as one more group.
 * Throws on a source file directly in apps/ or packages/: no group would lint it.
 */
export const lintGroups = (root: string): ReadonlyArray<ReadonlyArray<string>> => {
  const groups: string[][] = []
  const rootFiles: string[] = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || SKIPPED.has(entry.name)) continue
    if (entry.isFile() && SOURCE.test(entry.name)) rootFiles.push(entry.name)
    else if (entry.isDirectory() && SPLIT.has(entry.name)) {
      for (const child of fs.readdirSync(path.join(root, entry.name), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (child.isDirectory() && child.name !== "node_modules") groups.push([`${entry.name}/${child.name}`])
        else if (child.isFile() && SOURCE.test(child.name)) throw new Error(`lint: ${entry.name}/${child.name} sits directly in ${entry.name}/, where nothing lints it; move it into a package`)
      }
    } else if (entry.isDirectory()) groups.push([entry.name])
  }
  if (rootFiles.length > 0) groups.push(rootFiles)
  return groups.filter((group) => group.every((entry) => !fs.statSync(path.join(root, entry)).isDirectory() || hasSource(path.join(root, entry))))
}

if (import.meta.main) {
  const repo = path.resolve(import.meta.dir, "..")
  const args = process.argv.slice(2)
  let failed = 0
  for (const group of lintGroups(repo)) {
    const result = Bun.spawnSync([process.execPath, "--bun", "oxlint", ...args, ...group], { cwd: repo, stdout: "inherit", stderr: "inherit" })
    if (result.exitCode !== 0) {
      failed += 1
      console.error(`lint: ${group.join(" ")} exited with ${result.exitCode}`)
    }
  }
  if (failed > 0) {
    console.error(`lint: ${failed} part${failed === 1 ? "" : "s"} failed`)
    process.exit(1)
  }
}
