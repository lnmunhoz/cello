// CEL-56: puts the approved labels on the CEL board, through the `cello` CLI only.
//
//   bun scripts/apply-cel56-labels.ts [--project CEL] [--dry-run]
//
// 1. Creates the 5 kinds and 15 areas, with the page's colours (kinds one colour each, areas one
//    quieter colour per group), and recolours `server`, which stays as an area. Each goes in its
//    label group (CEL-52): kinds in kind, areas in area, and M2 and M3, when they exist, in milestone.
// 2. Labels every task in the table below with its kind and areas: it adds what's missing, and takes
//    off `ui` and any kind or area the table doesn't give it. Other labels (M2, M3) are left alone.
//    A task the table doesn't list only loses `ui`. Archived tasks aren't listed, so they keep `ui`,
//    hidden once it's archived.
// 3. Archives `ui`, last, which can't be undone. Labels belong to one project (CEL-80), so archiving
//    it hides it on this project's tasks only.
//
// Running it again changes nothing: every step checks first. --dry-run prints what it would do.
// CELLO_CLI names the command to run ("cello" by default; "bun apps/cli/src/bin.ts" from source),
// and CELLO_PORT the server, as for `cello` itself. The proposal it applies:
// http://127.0.0.1:4747/CEL/pages/labels-for-cel-what-part-of-cello-and-what-kind-of-work

import { asList, asObject, type JsonValue, parseJsonObject, stringList } from "./json.ts"

export const KIND_COLORS = {
  feature: "#3B82F6",
  bug: "#EF4444",
  polish: "#8B5CF6",
  chore: "#6B7280",
  docs: "#14B8A6",
} as const
export type Kind = keyof typeof KIND_COLORS

/** Areas in three groups, each with one quieter colour, so a card with three labels isn't a rainbow. */
export const AREA_GROUPS = {
  "app screens": { color: "#5B9A74", areas: ["board", "list", "task-panel", "review", "pages", "sidebar", "search", "viewer"] },
  agents: { color: "#C08552", areas: ["agents", "cli"] },
  "under the hood": { color: "#8D7B68", areas: ["server", "data", "desktop", "tests", "release"] },
} as const
export type Area = (typeof AREA_GROUPS)[keyof typeof AREA_GROUPS]["areas"][number]

/** Every label this script manages, with its colour: the kinds, then the areas. */
export const LABELS: ReadonlyArray<{ readonly name: string; readonly color: string }> = [
  ...Object.entries(KIND_COLORS).map(([name, color]) => ({ name, color })),
  ...Object.values(AREA_GROUPS).flatMap((g) => g.areas.map((name) => ({ name, color: g.color }))),
]

/** The label group (CEL-52) each managed label goes in, and the milestones, which it groups but doesn't create. */
export const groupOf = (name: string): "kind" | "area" => (name in KIND_COLORS ? "kind" : "area")
export const MILESTONES = ["m2", "m3"]

/** The label being replaced by the areas. */
export const RETIRED = "ui"

export interface Row {
  readonly kind: Kind
  readonly areas: ReadonlyArray<Area>
}

const row = (kind: Kind, ...areas: Area[]): Row => ({ kind, areas })

/** The page's table, task by task. CEL-40 (canceled) is left out, as on the page. */
export const TABLE = new Map(Object.entries({
  "CEL-1": row("chore", "agents", "board", "server"),
  "CEL-2": row("feature", "board", "server"),
  "CEL-3": row("feature", "cli"),
  "CEL-4": row("feature", "agents", "server"),
  "CEL-5": row("feature", "agents", "board", "task-panel"),
  "CEL-6": row("feature", "agents", "board"),
  "CEL-7": row("feature", "list", "search"),
  "CEL-8": row("chore", "server", "cli", "release"),
  "CEL-9": row("polish", "board"),
  "CEL-10": row("feature", "review", "cli"),
  "CEL-11": row("feature", "search", "cli", "server"),
  "CEL-12": row("feature", "viewer"),
  "CEL-13": row("feature", "pages", "cli"),
  "CEL-14": row("feature", "desktop", "viewer"),
  "CEL-15": row("feature", "agents", "cli"),
  "CEL-16": row("bug", "tests"),
  "CEL-17": row("bug", "server"),
  "CEL-18": row("chore", "server", "cli"),
  "CEL-19": row("bug", "pages"),
  "CEL-20": row("feature", "task-panel", "pages"),
  "CEL-21": row("feature", "board", "list"),
  "CEL-22": row("polish", "review"),
  "CEL-23": row("feature", "data", "cli"),
  "CEL-24": row("feature", "sidebar"),
  "CEL-25": row("bug", "board", "desktop"),
  "CEL-26": row("feature", "pages"),
  "CEL-27": row("polish", "desktop", "sidebar"),
  "CEL-28": row("feature", "agents"),
  "CEL-29": row("chore", "tests"),
  "CEL-30": row("docs", "cli"),
  "CEL-31": row("chore", "tests"),
  "CEL-32": row("feature", "tests"),
  "CEL-33": row("polish", "tests", "agents"),
  "CEL-34": row("feature", "agents"),
  "CEL-35": row("feature", "agents", "board"),
  "CEL-36": row("chore", "release"),
  "CEL-37": row("feature", "release", "desktop"),
  "CEL-38": row("polish", "review"),
  "CEL-39": row("feature", "task-panel"),
  "CEL-41": row("feature", "cli"),
  "CEL-42": row("feature", "pages"),
  "CEL-43": row("feature", "search"),
  "CEL-44": row("feature", "review", "pages"),
  "CEL-45": row("feature", "agents"),
  "CEL-46": row("feature", "agents", "cli"),
  "CEL-47": row("feature", "review", "agents", "cli"),
  "CEL-48": row("polish", "pages"),
  "CEL-49": row("polish", "task-panel"),
  "CEL-50": row("feature", "release"),
  "CEL-51": row("chore", "desktop", "release"),
  "CEL-52": row("feature", "board", "list"),
  "CEL-53": row("feature", "agents"),
  "CEL-54": row("bug", "pages", "desktop"),
  "CEL-55": row("feature", "agents"),
  // Made after the page was written; labelled the same way.
  "CEL-56": row("feature", "cli"),
  "CEL-57": row("feature", "agents", "cli"),
  "CEL-58": row("feature", "search", "board"),
  "CEL-59": row("chore", "tests", "data"),
}))

const MANAGED = new Set([...LABELS.map((l) => l.name), RETIRED])
const KINDS = new Set(Object.keys(KIND_COLORS))

export interface TaskPlan {
  readonly add: string[]
  readonly remove: string[]
}

/** What to add to and take off a task that has `current` (lower-case names), given its row (or none). */
export const planTask = (current: ReadonlyArray<string>, wanted: Row | undefined): TaskPlan => {
  if (wanted === undefined) return { add: [], remove: current.filter((name) => name === RETIRED) }
  const desired: ReadonlyArray<string> = [wanted.kind, ...wanted.areas]
  return {
    add: desired.filter((name) => !current.includes(name)),
    remove: current.filter((name) => MANAGED.has(name) && !desired.includes(name)),
  }
}

/** Runs one `cello` command and returns what it printed, or the failure it printed. */
export type Cli = (args: ReadonlyArray<string>) => Promise<{ readonly out: string; readonly failure: string | null }>

interface ListedLabel {
  readonly label: { readonly id: string; readonly name: string; readonly color: string; readonly group: string; readonly archivedAt: number | null }
}
interface ListedTask {
  readonly key: string
  readonly labelIds: ReadonlyArray<string>
}
interface ListedStatus {
  readonly name: string
  readonly deletedAt: number | null
}

// What `cello ... --json` printed, read field by field; an item that doesn't have the fields is left out.
const readLabel = (item: JsonValue): ListedLabel | undefined => {
  const label = asObject(asObject(item)?.["label"])
  if (label === undefined) return undefined
  const { id, name, color, group } = label
  const archivedAt = label["archivedAt"] ?? null
  if (typeof id !== "string" || typeof name !== "string" || typeof color !== "string" || typeof group !== "string") return undefined
  if (archivedAt !== null && typeof archivedAt !== "number") return undefined
  return { label: { id, name, color, group, archivedAt } }
}
const readStatus = (item: JsonValue): ListedStatus | undefined => {
  const status = asObject(item)
  const name = status?.["name"]
  const deletedAt = status?.["deletedAt"] ?? null
  return typeof name === "string" && (deletedAt === null || typeof deletedAt === "number") ? { name, deletedAt } : undefined
}
const readTask = (item: JsonValue): ListedTask | undefined => {
  const task = asObject(item)
  return task !== undefined && typeof task["key"] === "string" ? { key: task["key"], labelIds: stringList(task["labelIds"]) } : undefined
}

/** Applies the labels; returns one line per change made (or that would be, with `dryRun`). */
export const apply = async (
  cli: Cli,
  options: { readonly project: string; readonly dryRun: boolean },
): Promise<string[]> => {
  const { project, dryRun } = options
  const lines: string[] = []
  const call = async (args: ReadonlyArray<string>) => {
    const { out, failure } = await cli(args)
    if (failure !== null) throw new Error(`cello ${args.join(" ")} failed: ${failure}`)
    return out
  }
  /** The list under `key` in what `cello <args> --json` printed, each item read by `read`. */
  const listed = async <T>(args: ReadonlyArray<string>, key: string, read: (item: JsonValue) => T | undefined): Promise<T[]> => {
    const printed = parseJsonObject(await call([...args, "--json"]), `cello ${args.join(" ")} --json`)
    return asList(printed[key]).flatMap((item) => read(item) ?? [])
  }
  const change = async (line: string, args: ReadonlyArray<string>) => {
    lines.push(dryRun ? `Would: ${line}` : line)
    if (!dryRun) await call(args)
  }
  const labelList = () => listed(["label", "list", "--project", project], "labels", readLabel)

  // 1. The labels, with their colours and groups.
  const before = await labelList()
  for (const wanted of LABELS) {
    const found = before.find((l) => l.label.name.toLowerCase() === wanted.name)
    const group = groupOf(wanted.name)
    if (found === undefined) {
      await change(`created label ${wanted.name} ${wanted.color} in ${group}`, [
        "label", "create", wanted.name, "--color", wanted.color, "--group", group, "--project", project,
      ])
      continue
    }
    if (found.label.archivedAt !== null) {
      throw new Error(`The label ${found.label.name} is archived, so it can't be used. Ask Lucas: there's no unarchive yet.`)
    }
    const recolour = found.label.color.toUpperCase() !== wanted.color
    const regroup = found.label.group !== group
    if (recolour || regroup) {
      const line = recolour
        ? `recoloured label ${found.label.name} ${found.label.color} → ${wanted.color}${regroup ? ` and put it in ${group}` : ""}`
        : `put label ${found.label.name} in ${group}`
      await change(line, [
        "label", "update", found.label.name,
        ...(recolour ? ["--color", wanted.color] : []),
        ...(regroup ? ["--group", group] : []),
        "--project", project,
      ])
    }
  }
  for (const milestone of before.filter((l) => MILESTONES.includes(l.label.name.toLowerCase()) && l.label.archivedAt === null)) {
    if (milestone.label.group === "milestone") continue
    await change(`put label ${milestone.label.name} in milestone`, ["label", "update", milestone.label.name, "--group", "milestone", "--project", project])
  }

  // 2. Every task, whatever its status.
  const names = new Map((await labelList()).filter((l) => l.label.archivedAt === null).map((l) => [l.label.id, l.label.name.toLowerCase()]))
  // Live columns only: a deleted one (CEL-234) has no tasks, and its name may be taken again.
  const statuses = await listed(["context", "--project", project], "statuses", readStatus)
  const tasks: ListedTask[] = []
  for (const status of statuses.filter((s) => s.deletedAt === null)) {
    tasks.push(...(await listed(["task", "list", "--project", project, "--status", status.name], "tasks", readTask)))
  }
  const byNumber = (a: ListedTask, b: ListedTask) => Number(a.key.split("-")[1]) - Number(b.key.split("-")[1])
  const unlabelled: string[] = []
  for (const task of tasks.sort(byNumber)) {
    const current = task.labelIds.flatMap((id) => names.get(id) ?? [])
    const { add, remove } = planTask(current, TABLE.get(task.key))
    if (add.length || remove.length) {
      const changes = [...add.map((n) => `+${n}`), ...remove.map((n) => `-${n}`)]
      await change(`${task.key} ${changes.join(" ")}`, ["task", "label", task.key, ...changes])
    }
    if (!TABLE.has(task.key) && !current.some((n) => KINDS.has(n))) unlabelled.push(task.key)
  }

  // 3. Retire `ui`.
  const retired = (await labelList()).find((l) => l.label.name.toLowerCase() === RETIRED)
  if (retired !== undefined && retired.label.archivedAt === null) {
    const line = `label ${retired.label.name} (it can't be undone: there's no unarchive)`
    lines.push(dryRun ? `Would: archive ${line}` : `archived ${line}`)
    if (!dryRun) await call(["label", "archive", retired.label.name, "--project", project])
  }

  if (lines.length === 0) lines.push(`Nothing to change: ${project}'s labels already match the CEL-56 table.`)
  if (unlabelled.length) lines.push(`Not in the table, so without a kind: ${unlabelled.join(", ")}. Label them with \`cello task label\`.`)
  return lines
}

/** `cello` as a process: CELLO_CLI, or `cello` on the PATH. */
const processCli = (command: ReadonlyArray<string>): Cli => async (args) => {
  const proc = Bun.spawn([...command, ...args], { stdout: "pipe", stderr: "pipe", env: process.env })
  const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return { out: out.trimEnd(), failure: code === 0 ? null : err.trim() || `exit code ${code}` }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const at = args.indexOf("--project")
  const project = at === -1 ? "CEL" : args[at + 1] ?? "CEL"
  const command = (process.env.CELLO_CLI ?? "cello").split(/\s+/).filter(Boolean)
  try {
    const lines = await apply(processCli(command), {
      project,
      dryRun: args.includes("--dry-run"),
    })
    console.log(lines.join("\n"))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
