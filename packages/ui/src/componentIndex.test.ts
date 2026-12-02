import { describe, expect, it } from "vitest"
import { INDEX_PATH, indexedFiles, indexRows, renderIndex, rowsOf, undocumented } from "./componentIndex.ts"

const FIXTURE = [
  `import { Thing as BaseThing } from "@ui-sdk/react/thing"`,
  `import { Popover } from "./Popover.tsx"`,
  `import { variants, type VariantProps } from "./variants.ts"`,
  ``,
  `// The model's lamp isn't a variant: an apostrophe in a comment.`,
  `const look = variants("base", { variant: { quiet: "a", loud: "b" }, size: { sm: "c", md: "d" } }, { variant: "quiet", size: "sm" })`,
  ``,
  `export type ThingProps = VariantProps<typeof look>`,
  ``,
  `/** A thing for things. More detail that the index leaves out. */`,
  `export function Thing({ variant, size }: ThingProps) {`,
  `  return <BaseThing className={look({ variant, size })} />`,
  `}`,
  ``,
  `/** Opens a palette. */`,
  `export function Picker({ layout }: { readonly layout?: "row" | "grid" }) {`,
  `  return <Popover />`,
  `}`,
  ``,
  `export const Bare = 1`,
].join("\n")

// Bun reads the files: the package stays free of node:, tests included (scripts/boundaries.ts).
const src = new URL("./", import.meta.url)
const index = await Bun.file(new URL("index.ts", src)).text()
const sources = new Map<string, string>([["index.ts", index]])
for (const file of indexedFiles(index)) sources.set(file, await Bun.file(new URL(file, src)).text())
const rows = indexRows((file) => sources.get(file) ?? "")

describe("rowsOf", () => {
  it("reads each export's variants, the @ui-sdk part or own component it uses, and its JSDoc's first sentence", () => {
    expect(rowsOf("Thing.tsx", FIXTURE)).toEqual([
      { file: "Thing.tsx", name: "Thing", variants: "variant: quiet, loud; size: sm, md", builtOn: "`@ui-sdk/react/thing`", use: "A thing for things." },
      { file: "Thing.tsx", name: "Picker", variants: "layout: row, grid", builtOn: "own, on Popover", use: "Opens a palette." },
      { file: "Thing.tsx", name: "Bare", variants: "", builtOn: "own", use: "" },
    ])
  })
})

describe("COMPONENTS.md", () => {
  it("gives every export a JSDoc line saying when to use it", () => {
    expect(undocumented(rows)).toEqual([])
  })

  it("matches the components; run `bun run docs:ui` when it doesn't", async () => {
    const written = await Bun.file(new URL(`../../../${INDEX_PATH}`, import.meta.url)).text()
    expect(written).toBe(renderIndex(rows))
  })
})
