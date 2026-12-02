// Labels in the CLI (CEL-56): `cello task label CEL-12 +board -ui` and `cello label list`. The pure parts:
// reading the changes, matching names (with close matches for a typo), label groups (CEL-52) and the list's text.
import { type Label, LABEL_GROUP_NAMES, LABEL_GROUPS, type LabelGroup } from "@cello/contract/entities"
import type { LabelList } from "@cello/contract/views"
import { type NameProblem, nameProblemText } from "@cello/domain/names"
import { andList, columns, plural } from "./format.ts"

const FLAGS = new Set(["--json", "--help", "-h"])

/**
 * `cello task label CEL-1 +board -ui` as the parser can take it: `-ui` would read as the flags -u -i,
 * so the changes go after a `--`, with the flags before the key. Other commands pass through.
 */
export const labelArgs = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (args[0] !== "task" || args[1] !== "label") return args
  const rest = args.slice(2)
  if (rest.includes("--") || rest.some((a) => a === "--help" || a === "-h")) return args
  const flags = rest.filter((a) => FLAGS.has(a))
  const [key, ...changes] = rest.filter((a) => !FLAGS.has(a))
  if (key === undefined) return args
  return ["task", "label", ...flags, key, ...(changes.length ? ["--", ...changes] : [])]
}

export interface Changes {
  readonly add: ReadonlyArray<string>
  readonly remove: ReadonlyArray<string>
}

/** `+name` adds, `-name` removes; names in lower case, each once. A string is the reason they can't be read. */
export const parseChanges = (tokens: ReadonlyArray<string>): Changes | string => {
  if (tokens.length === 0) return "Say which labels to add and remove, e.g. `cello task label CEL-12 +board -ui`."
  const add: string[] = []
  const remove: string[] = []
  for (const token of tokens) {
    const sign = token[0]
    const name = token.slice(1).trim().toLowerCase()
    if (sign !== "+" && sign !== "-") {
      return `Each change starts with + to add a label or - to remove one, e.g. +board -ui; "${token}" has neither.`
    }
    if (name === "") return `"${token}" names no label: write ${sign}board to ${sign === "+" ? "add" : "remove"} board.`
    const list = sign === "+" ? add : remove
    if (!list.includes(name)) list.push(name)
  }
  return { add, remove }
}

/**
 * `task label`'s refusal of names no label has (TaskActions finds them all at once), each with its close matches:
 * nothing is ever created implicitly.
 */
export const unknownLabelsText = (problems: ReadonlyArray<NameProblem>): string => {
  const parts = problems.map((p, i) => nameProblemText(p, i === 0 ? {} : { lead: "none" }))
  return `${andList(parts)}. Nothing was changed. Labels: ${problems[0]?.names.join(", ") || "none yet"}. ` +
    "Make a new one with `cello label create <name>`."
}

/** A task's labels by name, in its order; archived labels (missing from `labels`) are left out, as on the cards. */
export const labelNames = (task: { readonly labelIds: ReadonlyArray<string> }, labels: ReadonlyArray<Label>): ReadonlyArray<string> =>
  task.labelIds.flatMap((id) => labels.flatMap((l) => (l.id === id && l.archivedAt === null ? [l.name] : [])))

const counts = (key: string, tasks: number) => (tasks ? `${plural(tasks, "task")} in ${key}` : "")

/** `--group area`, in any case, and `other` for none (what every screen calls it); a string is the reason it can't be read. */
export const parseGroup = (value: string): LabelGroup | string => {
  const wanted = value.trim().toLowerCase()
  const group = LABEL_GROUPS.find((g) => g === wanted || LABEL_GROUP_NAMES[g].toLowerCase() === wanted)
  return group ?? `No group named "${value}". Groups: ${LABEL_GROUPS.join(", ")} (shown as ${LABEL_GROUP_NAMES.none}). Nothing was changed.`
}

/** How a group reads after a label's colour: "Kind", "Other". */
export const groupWord = (group: LabelGroup): string => LABEL_GROUP_NAMES[group]

const GROUP_HEADINGS = LABEL_GROUP_NAMES

/**
 * `cello label list`: the project's live labels with colour and counts, then the archived ones on one line. Once any
 * label has a group (CEL-52), each group gets a heading, in LABEL_GROUPS' order, the ungrouped last.
 */
export const labelListText = (list: LabelList): string => {
  const key = list.project.key
  if (list.labels.length === 0) return `No labels yet in ${key}. Make one with \`cello label create <name> --color #3B82F6\`.`
  const archived = list.labels.filter((l) => l.label.archivedAt !== null)
  const live = list.labels
    .filter((l) => l.label.archivedAt === null)
    .sort((a, b) => LABEL_GROUPS.indexOf(a.label.group) - LABEL_GROUPS.indexOf(b.label.group))
  const rows = columns(live.map((l) => [l.label.name, l.label.color, counts(key, l.tasks) || "no tasks"]))
  const grouped = live.some((l) => l.label.group !== "none")
  const lines = grouped
    ? live.flatMap((l, i) => {
      const heading = i === 0 || live[i - 1]!.label.group !== l.label.group
        ? [...(i === 0 ? [] : [""]), GROUP_HEADINGS[l.label.group]]
        : []
      return [...heading, `  ${rows[i]}`]
    })
    : rows
  if (archived.length) {
    const names = archived.map((l) => {
      const n = counts(key, l.tasks)
      return n ? `${l.label.name} (${n})` : l.label.name
    })
    lines.push(...(lines.length ? [""] : []), `Archived (hidden from cards and pickers; tasks keep the link): ${names.join(", ")}`)
  }
  return lines.join("\n")
}

/** "bug  #EF4444  Kind": the group shows when it was asked for or isn't none. */
export const labelLine = (label: Label, groupAsked: boolean) =>
  `${label.name}  ${label.color}${groupAsked || label.group !== "none" ? `  ${groupWord(label.group)}` : ""}`

/** `cello label update`: what changed, or what it already was (`seq` null). */
export const labelUpdatedText = (
  written: { readonly result: Label; readonly seq: number | null },
  asked: { readonly color: boolean; readonly group: LabelGroup | undefined },
): string => {
  const label = written.result
  if (written.seq !== null) return `Updated label ${labelLine(label, asked.group !== undefined)}`
  const already = [
    ...(asked.color || asked.group === undefined ? [label.color] : []),
    ...(asked.group === undefined ? [] : [`in ${groupWord(asked.group)}`]),
  ]
  return `Label ${label.name} is already ${already.join(", ")}.`
}

/** `cello label archive`: what archiving did to the `tasks` that carry it. */
export const labelArchivedText = (written: { readonly result: Label; readonly seq: number | null }, tasks: number, projectKey: string): string => {
  if (written.seq === null) return `Label ${written.result.name} was already archived.`
  const one = tasks === 1
  const where = tasks
    ? ` It no longer shows on the ${plural(tasks, "task")} in ${projectKey} that ${one ? "carries" : "carry"} it (${one ? "the task keeps" : "they keep"} the link underneath),`
    : " No task carries it. It"
  return `Archived label ${written.result.name}.${where} can't be added to tasks, and its name stays taken.`
}
