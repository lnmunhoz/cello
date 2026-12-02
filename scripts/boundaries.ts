// Who may import what in the repo (CEL-18). The rules are read from the code itself, so a boundary that only
// exists in a diagram can't drift: scripts/boundaries.test.ts runs them over the whole tree, and
// scripts/split-shared.ts reads imports the same way to write each package's dependencies.
//
// Packages (packages/<name>, imported as @cello/<name>):
//   domain   the board's rules. Pure: effect and fractional-indexing, no node:, no other @cello package.
//   text     markdown, diffs, links, search text. Pure; may import domain.
//   release  builds, versions, update channels. Pure; may import domain.
//   host     Node and macOS only (server lock, launchd, log rotation). The web app never imports it.
//   ui       the design system (packages/ui/AGENTS.md). React, @ui-sdk/react and lucide-react only; only the web app imports it.
//   mcp      the MCP toolkit (CEL-239): CelloClient and the contract only, no node:, so the server can serve it too.

import * as fs from "node:fs"
import * as path from "node:path"
import { readJsonObject, stringMap } from "./json.ts"

export interface Violation {
  readonly file: string
  readonly rule: string
  readonly message: string
}

/** Directories no code of ours lives in. */
const SKIPPED_DIRS = new Set(["node_modules", "dist", "dist-electron", "test-results", "playwright-report", ".cello", ".git", ".claude", "evidence"])
/** Where code lives: every package and app, plus the repo's e2e specs and scripts. */
const ROOTS = ["packages", "apps", "e2e", "scripts"]
const SOURCE = /\.(?:ts|tsx|mts|cts)$/
const TEST = /\.test\.tsx?$/

/** Files that write imports as text (the rules' own fixtures, the split script's map), not as code. */
const TALKS_ABOUT_IMPORTS = new Set(["scripts/boundaries.test.ts", "scripts/split-shared.ts", "scripts/split-shared.test.ts"])

const walk = (dir: string, into: string[]): void => {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) walk(path.join(dir, entry.name), into)
    } else if (SOURCE.test(entry.name)) into.push(path.join(dir, entry.name))
  }
}

/** Every source file under packages, apps, e2e and scripts, as paths relative to `root` with `/`. */
export const sourceFiles = (root: string): ReadonlyArray<string> => {
  const found: string[] = []
  for (const top of ROOTS) walk(path.join(root, top), found)
  return found
    .flatMap((file) => {
      const relative = path.relative(root, file).split(path.sep).join("/")
      return TALKS_ABOUT_IMPORTS.has(relative) ? [] : [relative]
    })
    .sort()
}

/**
 * Statement-level imports and re-exports, with their specifier on the same line or a later one:
 * `import type { A } from "x"`, `export { b } from "x"`, `import "x"`. Anchored to a line start, so one written inside
 * a string or after code on the same line is not counted. Bun's scanner leaves out type-only ones, which count here.
 */
const STATEMENT_FROM = /^[ \t]*(?:import|export)\b(?!\s*\()[^;"'`]*?\bfrom\s*(["'])([^"'\n]+)\1/gm
const SIDE_EFFECT = /^[ \t]*import\s*(["'])([^"'\n]+)\1/gm

/**
 * The module names a file imports, from Bun's own parser (every `import` and `export … from`, dynamic `import()` with a
 * string or template specifier, `require()`; strings, comments and templates that only look like imports are not
 * counted, wherever they sit on a line) plus the type-only imports it drops. `file` picks the parser: .tsx for JSX.
 */
export const importsOf = (source: string, file = "x.ts"): ReadonlyArray<string> => {
  const transpiler = new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" })
  const found = new Set<string>()
  let scanned: ReadonlyArray<{ readonly kind: string; readonly path: string }>
  try {
    scanned = transpiler.scanImports(source)
  } catch (error) {
    throw new Error(`${file} can't be parsed: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  for (const { kind, path: specifier } of scanned) {
    // The JSX runtime Bun adds to a .tsx file's imports is not something the file wrote.
    if (kind === "require-call" && JSX_RUNTIME.has(specifier) && !source.includes(`require("${specifier}")`)) continue
    found.add(specifier)
  }
  for (const pattern of [STATEMENT_FROM, SIDE_EFFECT]) for (const match of source.matchAll(pattern)) found.add(match[2]!)
  return [...found]
}

const JSX_RUNTIME = new Set(["react", "react/jsx-runtime", "react/jsx-dev-runtime"])

/** The package or app a file belongs to: `packages/domain/src/x.ts` is "packages/domain". Null for e2e and scripts. */
export const ownerOf = (file: string): string | null => {
  const match = /^(packages|apps)\/([^/]+)\//.exec(file)
  return match ? `${match[1]}/${match[2]}` : null
}

/** `@cello/domain/taskKey` is "@cello/domain"; anything else is null. */
export const celloPackageOf = (specifier: string): string | null => {
  const match = /^(@cello\/[^/]+)/.exec(specifier)
  return match ? match[1]! : null
}

/** `effect/Effect` is "effect", `@effect/vitest` stays whole. */
const externalName = (specifier: string): string => (specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]!)

/** What a file may import from outside the repo, by the package it sits in. Null means no rule. */
const PURE_ALLOWED = new Map(Object.entries({
  "packages/domain": { external: ["effect", "fractional-indexing"], cello: [] },
  "packages/text": { external: ["effect"], cello: ["@cello/domain"] },
  "packages/release": { external: ["effect"], cello: ["@cello/domain"] },
  "packages/ui": { external: ["react", "@ui-sdk/react", "lucide-react"], cello: [] },
}))
/** Only tests may use these, as the test runner. */
const TEST_ONLY = new Set(["vitest", "@effect/vitest"])

const isNode = (specifier: string): boolean => specifier.startsWith("node:")

const dependenciesOf = (root: string, owner: string): ReadonlySet<string> => {
  const file = path.join(root, owner, "package.json")
  if (!fs.existsSync(file)) return new Set()
  const json = readJsonObject(file)
  return new Set([...Object.keys(stringMap(json["dependencies"])), ...Object.keys(stringMap(json["devDependencies"])), ...Object.keys(stringMap(json["peerDependencies"]))])
}

/** Every import in the tree that breaks a rule, in file order. Empty means the boundaries hold. */
export const checkBoundaries = (root: string): ReadonlyArray<Violation> => {
  const violations: Violation[] = []
  const declared = new Map<string, ReadonlySet<string>>()
  for (const file of sourceFiles(root)) {
    const owner = ownerOf(file)
    const isTest = TEST.test(file)
    const add = (rule: string, message: string) => violations.push({ file, rule, message })
    for (const specifier of importsOf(fs.readFileSync(path.join(root, file), "utf8"), file)) {
      const cello = celloPackageOf(specifier)

      // 5. @cello/shared is gone, with no shim.
      if (cello === "@cello/shared") add("no-shared", `imports ${specifier}: @cello/shared no longer exists`)

      // 1. The web app and the client run in a browser, and the MCP toolkit runs wherever a client does: no @cello/host, no node:.
      if ((owner === "apps/web" || owner === "packages/client" || owner === "packages/mcp") && !isTest && file.includes("/src/")) {
        if (cello === "@cello/host") add("browser-no-host", `imports ${specifier}: ${owner} runs in a browser, @cello/host is Node and macOS only`)
        if (isNode(specifier)) add("browser-no-node", `imports ${specifier}: ${owner} runs in a browser`)
      }

      // 2, 3 and 6. The pure packages: domain imports nothing of ours, text and release only domain, and none touch node:.
      const pure = owner === null ? undefined : PURE_ALLOWED.get(owner)
      if (owner !== null && pure !== undefined && !specifier.startsWith(".")) {
        if (isNode(specifier)) add("pure-no-node", `imports ${specifier}: ${owner} stays free of Node so the browser can import it`)
        else if (cello !== null) {
          if (!pure.cello.includes(cello)) add("pure-imports", `imports ${cello}: ${owner} may import ${pure.cello.length === 0 ? "no @cello package" : pure.cello.join(", ")}`)
        } else if (!(isTest && TEST_ONLY.has(externalName(specifier))) && !pure.external.includes(externalName(specifier))) {
          add("pure-imports", `imports ${specifier}: ${owner} may import only ${pure.external.join(" and ")}`)
        }
      }

      // 7. The design system is the web app's: nothing else imports it.
      if (cello === "@cello/ui" && owner !== "apps/web" && owner !== "packages/ui") add("ui-web-only", `imports ${specifier}: only apps/web may import @cello/ui`)

      // 4. A package imports only the @cello packages its package.json lists.
      if (owner !== null && cello !== null && cello !== "@cello/shared" && cello !== `@cello/${owner.split("/")[1]}`) {
        if (!declared.has(owner)) declared.set(owner, dependenciesOf(root, owner))
        if (!declared.get(owner)!.has(cello)) add("undeclared", `imports ${cello} but ${owner}/package.json doesn't list it`)
      }
    }
  }
  return violations
}
