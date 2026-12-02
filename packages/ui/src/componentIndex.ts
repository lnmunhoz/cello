// COMPONENTS.md, the index of what @cello/ui exports, read from the source (`bun run docs:ui`). Each row comes from
// the export itself: its variants from the `variants()` table it takes, the @ui-sdk part from what it uses, and
// "when to use" from the first sentence of its JSDoc, so that line is written once, next to the component.
// Pure: the runner (packages/ui/scripts/docs.ts) and the test hand it the files.

export const INDEX_PATH = "packages/ui/COMPONENTS.md"

// Written as constants so scripts/boundaries.ts, which reads imports as text too, doesn't take them for imports.
const REEXPORT = /^export \* from "\.\/([^"]+)"/gm
const SDK_IMPORT = /^import (type )?\{([^}]*)\} from "(@ui-sdk\/[^"]+)"/gm
const OWN_IMPORT = /^import \{([^}]*)\} from "\.\/\w+\.tsx"/gm

export interface IndexRow {
  readonly file: string
  readonly name: string
  readonly variants: string
  readonly builtOn: string
  readonly use: string
}

/** The files `index.ts` re-exports, in its order: `export * from "./Button.tsx"` is "Button.tsx". */
export const indexedFiles = (index: string): ReadonlyArray<string> => [...index.matchAll(REEXPORT)].map((m) => m[1]!)

/** `{ A as B, type C, D }` from an import: local name to imported name, type-only ones left out. */
const importNames = (list: string): ReadonlyArray<readonly [string, string]> =>
  list
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith("type "))
    .map((part) => {
      const [imported, local] = part.split(/\s+as\s+/)
      return [local ?? imported!, imported!] as const
    })

/** The text from `start` to the bracket that closes the one at `start`, skipping strings and template literals. */
const balanced = (source: string, start: number): string => {
  let depth = 0
  let quote: string | null = null
  for (let i = start; i < source.length; i++) {
    const c = source[i]!
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = null
    } else if (c === '"' || c === "'" || c === "`") quote = c
    else if (c === "(" || c === "{" || c === "[") depth++
    else if (c === ")" || c === "}" || c === "]") {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  return source.slice(start)
}

/** An object literal's own keys (`{ a: 1, b: { c: 2 } }` is a and b), each with the text of its value. */
const topKeys = (object: string): ReadonlyArray<readonly [string, string]> => {
  const keys: Array<readonly [string, string]> = []
  let depth = 0
  let quote: string | null = null
  for (let i = 0; i < object.length; i++) {
    const c = object[i]!
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = null
    } else if (c === '"' || c === "'" || c === "`") quote = c
    else if (c === "{" || c === "(" || c === "[") depth++
    else if (c === "}" || c === ")" || c === "]") depth--
    else if (depth === 1) {
      const key = /^(\w+)\s*:/.exec(object.slice(i))
      if (key && /[{,\s]/.test(object[i - 1]!)) {
        const valueStart = i + key[0].length
        const brace = object.slice(valueStart).search(/\S/) + valueStart
        keys.push([key[1]!, object[brace] === "{" ? balanced(object, brace) : ""])
        i += key[0].length - 1
      }
    }
  }
  return keys
}

/** A `variants()` config's groups and the names in each: `{ size: { sm: "", md: "" } }` is [size, [sm, md]]. */
const variantKeys = (object: string): ReadonlyArray<readonly [string, ReadonlyArray<string>]> =>
  topKeys(object).map(([key, value]) => [key, topKeys(value).map(([name]) => name)] as const)

/** `source` with its comments blanked out, strings kept, so an apostrophe in a comment can't open a string. */
const withoutComments = (source: string): string => {
  let out = ""
  let quote: string | null = null
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quote) {
      out += c
      if (c === "\\") out += source[++i] ?? ""
      else if (c === quote) quote = null
    } else if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++
      out += "\n"
    } else if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2)
      i = end < 0 ? source.length : end + 1
    } else {
      if (c === '"' || c === "'" || c === "`") quote = c
      out += c
    }
  }
  return out
}

/** Each `const x = variants(base, { … }, defaults)` in a file, by name, as "variant: a, b; size: sm, md". */
const variantTables = (commented: string): ReadonlyMap<string, string> => {
  const source = withoutComments(commented)
  const tables = new Map<string, string>()
  for (const m of source.matchAll(/(?:export )?const (\w+) =\s*variants\(/g)) {
    const call = balanced(source, m.index + m[0].length - 1)
    const config = call.indexOf("{")
    if (config < 0) continue
    tables.set(m[1]!, variantKeys(balanced(call, config)).map(([key, names]) => `${key}: ${names.join(", ")}`).join("; "))
  }
  return tables
}

/** `type CheckboxSize = "sm" | "md"` in a file, by name, as "sm, md". */
const unionAliases = (source: string): ReadonlyMap<string, string> =>
  new Map([...source.matchAll(/type (\w+) = ((?:"[^"]+"\s*\|\s*)+"[^"]+")/g)].map((m) => [m[1]!, m[2]!.replaceAll(/"|\s/g, "").split("|").join(", ")]))

/** The first sentence of a JSDoc block, on one line. */
const firstSentence = (doc: string): string => {
  const text = doc
    .replaceAll(/^\/\*\*|\*\/$/g, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trim())
    .join(" ")
    .replaceAll(/\s+/g, " ")
    .trim()
  return /^(.*?[.!?])(?:\s|$)/.exec(text)?.[1] ?? text
}

/** A top-level statement starts at column 0 with something other than a closing bracket. */
const STATEMENT_START = /^[^\s})\]]/

/** One row per value a file exports (types and interfaces left out), in file order. */
export const rowsOf = (file: string, source: string): ReadonlyArray<IndexRow> => {
  const sdk = new Map<string, string>()
  for (const m of source.matchAll(SDK_IMPORT)) if (!m[1]) for (const [local] of importNames(m[2]!)) sdk.set(local, m[3]!)
  const own = new Map<string, string>()
  for (const m of source.matchAll(OWN_IMPORT)) for (const [local] of importNames(m[1]!)) own.set(local, local)
  const tables = variantTables(source)
  const aliases = unionAliases(source)

  const lines = source.split("\n")
  const statementEnd = (start: number) => {
    let end = start + 1
    while (end < lines.length && !STATEMENT_START.test(lines[end]!)) end++
    return end
  }
  // A props type declared beside the component (`InputProps`, Select's `CommonProps`), so its variants count too.
  const types = new Map<string, string>()
  lines.forEach((line, n) => {
    const name = /^(?:export )?(?:type|interface) (\w+)/.exec(line)?.[1]
    if (name) types.set(name, lines.slice(n, statementEnd(n)).join("\n"))
  })
  const withTypes = (text: string, seen = new Set<string>()): string =>
    [text, ...[...types].flatMap(([name, body]) => (!seen.has(name) && new RegExp(String.raw`\b${name}\b`).test(text) ? [withTypes(body, seen.add(name))] : []))].join("\n")

  const rows: IndexRow[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const decl = /^export (?:function|const) (\w+)|^export \{([^}]+)\}/.exec(line)
    if (!decl) continue
    const segment = lines.slice(i, statementEnd(i)).join("\n")
    const typed = withTypes(segment)

    const docEnd = i - 1
    let doc = ""
    if (docEnd >= 0 && lines[docEnd]!.trim().endsWith("*/")) {
      let docStart = docEnd
      while (docStart > 0 && !lines[docStart]!.trim().startsWith("/**")) docStart--
      doc = lines.slice(docStart, docEnd + 1).join("\n")
    }
    const use = doc === "" ? "" : firstSentence(doc)

    const variants = [
      ...[...typed.matchAll(/VariantProps<typeof (\w+)>/g)].map((m) => tables.get(m[1]!) ?? ""),
      ...[...typed.matchAll(/\b(variant|size|layout)\??:\s*((?:"[^"]+"\s*\|\s*)+"[^"]+")/g)].map((m) => `${m[1]}: ${m[2]!.replaceAll(/"|\s/g, "").split("|").join(", ")}`),
      ...[...typed.matchAll(/\b(variant|size|layout)\??:\s*(\w+)\b/g)].flatMap((m) => (aliases.has(m[2]!) ? [`${m[1]}: ${aliases.get(m[2]!)}`] : [])),
    ]
      .filter((v) => v !== "")
      .filter((v, n, all) => all.indexOf(v) === n)
      .join("; ")

    const names = decl[1] ? [decl[1]] : importNames(decl[2]!).map(([local]) => local)
    const body = segment.replace(/^export (?:function|const) \w+/, "")
    for (const name of names) {
      const used = (map: ReadonlyMap<string, string>) =>
        [...new Set([...map].flatMap(([local, from]) => (local === name || new RegExp(String.raw`\b${local}\b`).test(body) ? [from] : [])))]
      const parts = used(sdk)
      const on = used(own)
      rows.push({
        file,
        name,
        variants,
        builtOn: parts.length > 0 ? parts.map((p) => `\`${p}\``).join(", ") : on.length > 0 ? `own, on ${on.join(", ")}` : "own",
        use,
      })
    }
  }
  return rows
}

const cell = (text: string) => text.replaceAll("|", String.raw`\|`)

/** The whole of COMPONENTS.md. */
export const renderIndex = (rows: ReadonlyArray<IndexRow>): string => {
  const out = [
    "# @cello/ui components",
    "",
    "<!-- Generated by `bun run docs:ui` from packages/ui/src (each row's last column is its JSDoc's first sentence). Edit the source, not this file. -->",
    "",
    "Import everything from `@cello/ui`. Read [AGENTS.md](AGENTS.md) before adding to this list.",
  ]
  let file = ""
  for (const row of rows) {
    if (row.file !== file) {
      file = row.file
      out.push("", `## ${file}`, "", "| Export | Variants and sizes | Built on | When to use |", "| --- | --- | --- | --- |")
    }
    out.push(`| \`${row.name}\` | ${cell(row.variants)} | ${row.builtOn} | ${cell(row.use)} |`)
  }
  return `${out.join("\n")}\n`
}

/** The rows of every file `index.ts` lists; `read` gives a file's source by its name in src. */
export const indexRows = (read: (file: string) => string): ReadonlyArray<IndexRow> => indexedFiles(read("index.ts")).flatMap((file) => rowsOf(file, read(file)))

/** The exports with no JSDoc to take "when to use" from, as "Button.tsx Button". */
export const undocumented = (rows: ReadonlyArray<IndexRow>): ReadonlyArray<string> => rows.flatMap((row) => (row.use === "" ? [`${row.file} ${row.name}`] : []))
