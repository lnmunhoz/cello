// The design system's rules that reading the source can check (packages/ui/AGENTS.md). Each allow-list holds the
// files that broke a rule when it came in (CEL-240), so the list can only shrink.
import * as fs from "node:fs"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { importsOf, sourceFiles } from "./boundaries.ts"

const repoRoot = path.resolve(import.meta.dirname, "..")

// Entries may only be removed: convert the file's raw <button>s to Button (or another primitive), then delete its line.
const RAW_BUTTON_ALLOWED = new Set([
  "apps/web/src/app/Sidebar.tsx",
  "apps/web/src/board/BoardPage.tsx",
  "apps/web/src/chat/ChatComposer.tsx",
  "apps/web/src/chat/DockedBoard.tsx",
  "apps/web/src/chat/ThreadRow.tsx",
  "apps/web/src/diff/DiffView.tsx",
  "apps/web/src/docs/Mermaid.tsx",
  "apps/web/src/docs/Prose.tsx",
  "apps/web/src/issues/FacetPanel.tsx",
  "apps/web/src/issues/FilterRail.tsx",
  "apps/web/src/list/GroupHeading.tsx",
  "apps/web/src/milestones/MilestonesPage.tsx",
  "apps/web/src/screenshots/Screenshots.tsx",
  "apps/web/src/search/CommandBar.tsx",
  "apps/web/src/settings/BuildsPage.tsx",
  "apps/web/src/task/TaskPanel.tsx",
  "apps/web/src/updates/ReleasesPage.tsx",
  "apps/web/src/viewer/ViewerPanel.tsx",
])

// Entries may only be removed: wrap what the file uses from @ui-sdk in a @cello/ui export, then delete its line.
const UI_SDK_ALLOWED = new Set([
  "apps/web/src/app/AppShell.tsx", // shortcuts
  "apps/web/src/app/Sidebar.tsx", // shortcuts
  "apps/web/src/board/kanban.tsx", // core's transfer and roving focus: the board's own drag and drop primitive
  "apps/web/src/chat/ChatThread.tsx", // scroll-area
  "apps/web/src/issues/FilterRail.tsx", // shortcuts
  "apps/web/src/search/CommandBar.tsx", // shortcuts
  "apps/web/src/search/Preview.tsx", // shortcuts
  "apps/web/src/task/TaskPanel.tsx", // shortcuts
  "apps/web/src/viewer/ViewerPanel.tsx", // shortcuts
])

const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), "utf8")
const isTest = (file: string) => /\.test\.tsx?$/.test(file)
const webFiles = sourceFiles(repoRoot).filter((file) => file.startsWith("apps/web/src/") && !isTest(file))

/** The components a file takes from @cello/ui: capitalised value imports, type-only ones left out. */
const uiComponents = (source: string): ReadonlySet<string> => {
  const names = new Set<string>()
  for (const m of source.matchAll(/^import \{([^}]*)\} from "@cello\/ui"/gm))
    for (const part of m[1]!.split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()!
      if (/^[A-Z]/.test(name)) names.add(name)
    }
  return names
}

/**
 * The @cello/ui components (or only those in `only`) given `attribute` in `source`, as "Button:12". Only the tag's
 * own attributes count: a `className` inside one of its expressions (`render={<a className="…" />}`) belongs to
 * another element.
 */
export const attributeOnPrimitives = (source: string, attribute: string, only?: ReadonlySet<string>): ReadonlyArray<string> => {
  const found: string[] = []
  const names = uiComponents(source)
  if (names.size === 0) return found
  const attr = new RegExp(String.raw`^\s+${attribute}\s*=`)
  for (const m of source.matchAll(/<([A-Z]\w*)(?=[\s/>])/g)) {
    if (!names.has(m[1]!) || (only && !only.has(m[1]!))) continue
    let depth = 0
    let quote: string | null = null
    for (let i = m.index + m[0].length; i < source.length; i++) {
      const c = source[i]!
      if (quote) {
        if (c === quote) quote = null
      } else if (c === "{") depth++
      else if (c === "}") depth--
      else if (depth > 0) continue
      else if (c === '"' || c === "'") quote = c
      else if (c === ">") break
      else if (/\s/.test(c) && attr.test(source.slice(i))) {
        found.push(`${m[1]}:${source.slice(0, m.index).split("\n").length}`)
        break
      }
    }
  }
  return found
}

/** The @cello/ui components given a `className` in `source`, as "Button:12". */
export const classNamesOnPrimitives = (source: string): ReadonlyArray<string> => attributeOnPrimitives(source, "className")

describe("classNamesOnPrimitives", () => {
  it("finds a className on a @cello/ui component's own tag, and not on an element inside its props", () => {
    const source = [
      'import { Button, type ButtonProps, TooltipTrigger } from "@cello/ui"',
      'const a = <Button variant="ghost" className="mt-2">Go</Button>',
      'const b = <TooltipTrigger render={<a className="x" href="/" />} />',
      'const c = <Button onClick={() => setOpen((o) => !o)}>Go</Button>',
      'const d = <div className="flex"><Button>Go</Button></div>',
    ].join("\n")
    expect(classNamesOnPrimitives(source)).toEqual(["Button:2"])
  })

  it("finds another attribute on only the components named", () => {
    const source = ['import { Button, Chip } from "@cello/ui"', '<Button title="Go" />', '<Chip title="x" />', '<Button tooltip="Go" />'].join("\n")
    expect(attributeOnPrimitives(source, "title", new Set(["Button"]))).toEqual(["Button:2"])
  })
})

describe("the design system's rules, over the web app", () => {
  it("restyles no @cello/ui component with className: pick a variant or size, or add one", () => {
    const found = webFiles.flatMap((file) => classNamesOnPrimitives(read(file)).map((at) => `${file} ${at}`))
    expect(found).toEqual([])
  })

  it("gives no Button a native title: use its tooltip", () => {
    const buttons = new Set(["Button", "ButtonLink"])
    const found = webFiles.flatMap((file) => attributeOnPrimitives(read(file), "title", buttons).map((at) => `${file} ${at}`))
    expect(found).toEqual([])
  })

  it("adds no raw <button> outside the allow-list; use Button", () => {
    const withButton = webFiles.filter((file) => /<button\b/.test(read(file)))
    expect(withButton.filter((file) => !RAW_BUTTON_ALLOWED.has(file))).toEqual([])
    // A file that no longer has one leaves the list, so the list only shrinks.
    expect([...RAW_BUTTON_ALLOWED].filter((file) => !withButton.includes(file))).toEqual([])
  })

  it("imports @ui-sdk only in packages/ui, outside the allow-list", () => {
    const importers = sourceFiles(repoRoot).filter((file) => importsOf(read(file), file).some((specifier) => specifier.startsWith("@ui-sdk/")))
    expect(importers.filter((file) => !file.startsWith("packages/ui/") && !UI_SDK_ALLOWED.has(file))).toEqual([])
    expect([...UI_SDK_ALLOWED].filter((file) => !importers.includes(file))).toEqual([])
  })
})
