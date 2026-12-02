// `bun run docs:ui`: rewrites packages/ui/COMPONENTS.md from the components' source (src/componentIndex.ts).
// `--check` only reports drift. Bun's file API, not node:, keeps the package free of Node (scripts/boundaries.ts).
import { INDEX_PATH, indexedFiles, indexRows, renderIndex, undocumented } from "../src/componentIndex.ts"

const repo = new URL("../../../", import.meta.url)
const src = new URL("../src/", import.meta.url)
const check = process.argv.includes("--check")

const read = async (file: string) => Bun.file(new URL(file, src)).text()
const index = await read("index.ts")
const sources = new Map<string, string>([["index.ts", index]])
for (const file of indexedFiles(index)) sources.set(file, await read(file))
const rows = indexRows((file) => sources.get(file) ?? "")

const missing = undocumented(rows)
if (missing.length > 0) {
  console.error(`These exports need a JSDoc line saying when to use them:\n  ${missing.join("\n  ")}`)
  process.exit(1)
}

const target = Bun.file(new URL(INDEX_PATH, repo))
const before = (await target.exists()) ? await target.text() : ""
const after = renderIndex(rows)
if (check) {
  if (before !== after) {
    console.error(`Out of date: ${INDEX_PATH}. Run \`bun run docs:ui\`.`)
    process.exit(1)
  }
  console.log(`${INDEX_PATH} matches the components.`)
} else {
  await Bun.write(target, after)
  console.log(before === after ? "Already up to date." : `Updated ${INDEX_PATH}.`)
}
