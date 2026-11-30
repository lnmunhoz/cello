// The Issues tab's filter panel (CEL-52): on the left of the board and the list, every property with its
// values, each with a checkbox and how many tasks it would show. Labels come in their groups (Area cut
// to its busiest 6 until "Show all"), Milestone lists the project's open milestones and No milestone
// (CEL-113). Each section
// and label group folds, and the whole panel folds to a rail (./FilterRail.tsx), both kept on this device.
import type { BoardState } from "@cello/client/sync/applyEvents"
import {
  applyFilter,
  countWith,
  type Due,
  type FilterField,
  isActive,
  labelCount,
  labelsInScope,
  type Maker,
  matchContext,
  type MatchContext,
  milestoneKey,
  milestonesInScope,
  NO_MILESTONE,
  type TaskFilter,
  type Updated,
} from "@cello/client/sync/filters"
import type { Label, Milestone, Priority, Task } from "@cello/contract/entities"
import {
  BotIcon,
  CalendarClockIcon,
  CalendarIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  ClockIcon,
  MilestoneIcon,
  UserIcon,
} from "lucide-react"
import { type ReactNode, useState } from "react"
import { Button } from "../components/ui/Button.tsx"
import { type Checked, FacetOption } from "../components/ui/FacetOption.tsx"
import { SearchInput } from "../components/ui/Input.tsx"
import { PRIORITY_LABELS, PriorityIcon } from "../components/ui/PriorityIcon.tsx"
import { useNow } from "../lib/useNow.ts"
import { labelSections, milestoneRows, TOP_AREAS } from "./facets.ts"
import { FilterRail, HidePanelButton, useFolded, usePanelOpen } from "./FilterRail.tsx"
import { groupKey, NO_MILESTONE_NAME, pickedValues } from "./panelState.ts"
import { type FilterState, projectTasks, useFilter, useProjectBoard } from "./useFilter.ts"

const icon = "size-3.5 shrink-0 text-muted"
const on = (yes: boolean): Checked => (yes ? "on" : "off")
const toggled = <T,>(list: ReadonlyArray<T>, value: T): T[] => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value])

interface PanelProps {
  readonly state: FilterState
  readonly board: BoardState
  readonly tasks: ReadonlyArray<Task>
  readonly ctx: MatchContext
  /** Which sections are folded on this device, and how to fold one. */
  readonly folds: Folds
}

interface Folds {
  readonly folded: ReadonlyArray<string>
  readonly toggle: (key: string) => void
}

/** The filter panel, or nothing while the board loads. */
export function FacetPanel() {
  const state = useFilter()
  const loaded = useProjectBoard()
  const now = useNow()
  const open = usePanelOpen()
  const [folded, toggleFold] = useFolded()
  if (!loaded) return null
  const { board, workspaceId, project } = loaded
  const me = Object.values(board.actors).find((a) => a.kind === "human")?.name.split(" ")[0] ?? "You"
  // The project's own labels (CEL-80): another project's Kinds and Areas aren't offered here.
  const labels = labelsInScope(board, { projectId: project.id })
  // The project's milestones (CEL-113), closed ones too: a picked closed one still has its name.
  const milestones = milestonesInScope(board, { projectId: project.id })
  const picked = pickedValues(state.filter, {
    labels: new Map(labels.map((l) => [l.name.toLowerCase(), l.name])),
    milestones: new Map(milestones.map((m) => [milestoneKey(m.name), m.name])),
    me,
  })
  if (!open) return <FilterRail filter={state.filter} count={picked.length} />
  const folds: Folds = { folded, toggle: toggleFold }
  const summary = (field: FilterField) => picked.filter((p) => p.field === field).map((p) => p.name)
  // Real tasks only: one still being created has no number yet.
  const tasks = projectTasks(board, workspaceId, project.id).filter((t) => t.number > 0)
  const ctx = matchContext(board, { projectId: project.id }, now)
  const props: PanelProps = { state, board, tasks, ctx, folds }
  const shown = state.active ? applyFilter(tasks, state.filter, ctx).length : tasks.length

  return (
    <aside
      aria-label="Filters"
      data-facets
      className="hidden w-60 shrink-0 flex-col gap-3 overflow-y-auto border-r border-line px-3 pt-1 pb-4 md:flex"
    >
      <div className="flex h-7 shrink-0 items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted tabular-nums" data-filter-result>
          {state.active ? `${shown} of ${tasks.length} tasks` : `${tasks.length} tasks`}
        </span>
        <span className="flex items-center gap-1">
          {state.active ? (
            <Button variant="ghost" size="sm" onClick={state.clear}>
              Clear all
            </Button>
          ) : null}
          <HidePanelButton />
        </span>
      </div>
      <TextFilter state={state} />
      <Section name="Label" field="labels" filter={state.filter} folds={folds} summary={summary("labels")}>
        <LabelFacet props={props} labels={labels} />
      </Section>
      <Section name="Milestone" field="milestones" filter={state.filter} folds={folds} summary={summary("milestones")}>
        <MilestoneFacet props={props} milestones={milestones} />
      </Section>
      <Section name="Priority" field="priority" filter={state.filter} folds={folds} summary={summary("priority")}>
        {([1, 2, 3, 4, 0] as Priority[]).map((p) => (
          <Value key={p} props={props} field="priority" id={`priority-${p}`} name={PRIORITY_LABELS[p]} icon={<PriorityIcon priority={p} />}
            checked={on(state.filter.priority.includes(p))} toggle={(f) => ({ ...f, priority: toggled(f.priority, p) })} probe={{ priority: [p] }} />
        ))}
      </Section>
      <Section name="Created by" field="maker" filter={state.filter} folds={folds} summary={summary("maker")}>
        {(["agent", "human"] as Maker[]).map((m) => (
          <Value key={m} props={props} field="maker" id={`by-${m}`} name={m === "agent" ? "An agent" : me}
            icon={m === "agent" ? <BotIcon aria-hidden className={icon} /> : <UserIcon aria-hidden className={icon} />}
            checked={on(state.filter.maker.includes(m))} toggle={(f) => ({ ...f, maker: toggled(f.maker, m) })} probe={{ maker: [m] }} />
        ))}
      </Section>
      <Section name="Due date" field="due" filter={state.filter} folds={folds} summary={summary("due")}>
        {DUE.map((d) => (
          <Value key={d.id} props={props} field="due" id={`due-${d.id}`} name={d.name} icon={d.icon}
            checked={on(state.filter.due.includes(d.id))} toggle={(f) => ({ ...f, due: toggled(f.due, d.id) })} probe={{ due: [d.id] }} />
        ))}
      </Section>
      <Section name="Updated" field="updated" filter={state.filter} folds={folds} summary={summary("updated")}>
        {UPDATED.map((u) => (
          <Value key={u.id} props={props} field="updated" id={`updated-${u.id}`} name={u.name} icon={<ClockIcon aria-hidden className={icon} />}
            checked={on(state.filter.updated === u.id)} toggle={(f) => ({ ...f, updated: f.updated === u.id ? null : u.id })} probe={{ updated: u.id }} />
        ))}
      </Section>
    </aside>
  )
}

const DUE: ReadonlyArray<{ id: Due; name: string; icon: ReactNode }> = [
  { id: "overdue", name: "Overdue", icon: <CalendarClockIcon aria-hidden className="size-3.5 shrink-0 text-danger" /> },
  { id: "week", name: "Due this week", icon: <CalendarIcon aria-hidden className={icon} /> },
  { id: "none", name: "No due date", icon: <CircleDashedIcon aria-hidden className={icon} /> },
]
const UPDATED: ReadonlyArray<{ id: Updated; name: string }> = [
  { id: "day", name: "In the last 24 hours" },
  { id: "week", name: "In the last 7 days" },
]

/**
 * The text box. While you type, what you typed is what it shows, and each change goes out to the
 * filter (URL and the kept copy); the URL catches up a moment later, so showing it instead would snap
 * the text back and move the caret. Once you leave the box it shows the filter again, so Clear all
 * and a link reach it.
 */
function TextFilter({ state }: { state: FilterState }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <SearchInput
      aria-label="Filter by text"
      placeholder="Filter by text…"
      size="sm"
      value={draft ?? state.filter.text}
      onFocus={() => setDraft(state.filter.text)}
      onBlur={() => setDraft(null)}
      onChange={(e) => {
        const text = e.currentTarget.value
        setDraft(text)
        state.patch({ text })
      }}
    />
  )
}

/**
 * A property's heading and its values. The heading reads darker while it filters, and folds the values
 * away (kept on this device); folded, it still names what's picked.
 */
function Section({ name, field, filter, folds, summary, children }: {
  name: string
  field: FilterField
  filter: TaskFilter
  folds: Folds
  summary: ReadonlyArray<string>
  children: ReactNode
}) {
  const tone = isActive(filter, field) ? "text-ink" : "text-muted"
  const folded = folds.folded.includes(field)
  return (
    <section aria-label={name} data-facet={field} data-folded={folded ? "" : undefined} className="flex shrink-0 flex-col gap-0.5">
      <h3>
        <FoldHeading name={name} folded={folded} summary={summary} tone={tone} onToggle={() => folds.toggle(field)} size="section" />
      </h3>
      {folded ? null : children}
    </section>
  )
}

/**
 * A heading that folds what's under it. Folded, it still says what's picked there ("Area  agents"), so
 * a folded section never hides a filter.
 */
function FoldHeading({ name, folded, summary, tone, onToggle, size }: {
  name: string
  folded: boolean
  summary: ReadonlyArray<string>
  tone: string
  onToggle: () => void
  size: "section" | "group"
}) {
  return (
    <button
      type="button"
      aria-expanded={!folded}
      data-fold={name}
      onClick={onToggle}
      className={`flex h-6 w-full min-w-0 items-center gap-1 rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring ${size === "section" ? `text-xs font-medium ${tone}` : "text-[11px] tracking-wide text-faint uppercase"}`}
    >
      <ChevronDownIcon aria-hidden className={`size-3 shrink-0 text-faint ${folded ? "-rotate-90" : ""}`} />
      <span className="shrink-0">{name}</span>
      {folded && summary.length > 0 ? (
        <span className="ml-auto min-w-0 truncate pl-2 text-xs font-normal tracking-normal text-ink normal-case" data-fold-summary>
          {summary.join(", ")}
        </span>
      ) : null}
    </button>
  )
}

/** One value of a property other than labels, counted with the other filters on. */
function Value({ props, field, id, name, icon: shownIcon, checked, toggle, probe }: {
  props: PanelProps
  field: Exclude<FilterField, "labels">
  id: string
  name: string
  icon: ReactNode
  checked: Checked
  toggle: (f: TaskFilter) => TaskFilter
  probe: Partial<TaskFilter>
}) {
  const { state, tasks, ctx } = props
  return (
    <FacetOption id={id} name={name} icon={shownIcon} checked={checked} count={countWith(tasks, state.filter, ctx, field, probe)} onToggle={() => state.set(toggle(state.filter))} />
  )
}

const dot = (color: string) => <i aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />

/** Labels in their groups: Kind, Area (the busiest 6, then Show all), Milestone, Other. */
function LabelFacet({ props, labels }: { props: PanelProps; labels: ReadonlyArray<Label> }) {
  const { state, tasks, ctx, folds } = props
  const [showAll, setShowAll] = useState(false)
  const picked = state.filter.labels
  const sections = labelSections(labels, tasks, picked, showAll)
  if (sections.length === 0) return <p className="px-2 text-xs text-faint">No labels yet</p>
  return (
    <>
      {sections.map((section) => (
        <div key={section.group} className="flex flex-col" data-label-group={section.group}>
          {section.heading ? (
            <FoldHeading
              name={section.heading}
              folded={folds.folded.includes(groupKey(section.group))}
              summary={section.rows.filter((l) => picked.includes(l.name.toLowerCase())).map((l) => l.name)}
              tone=""
              onToggle={() => folds.toggle(groupKey(section.group))}
              size="group"
            />
          ) : null}
          {folds.folded.includes(groupKey(section.group)) ? null : section.rows.map((l) => {
            const name = l.name.toLowerCase()
            return (
              <FacetOption key={l.id} id={`label-${name}`} name={l.name} icon={dot(l.color)} checked={on(picked.includes(name))}
                count={labelCount(tasks, state.filter, ctx, name)} onToggle={() => state.patch({ labels: toggled(picked, name) })} />
            )
          })}
          {section.group === "area" && section.size > TOP_AREAS && !folds.folded.includes(groupKey("area")) ? (
            <Button variant="more" size="row" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              <ChevronDownIcon aria-hidden className={`size-3.5 ${showAll ? "rotate-180" : ""}`} />
              {showAll ? "Show fewer" : `Show all ${section.size}`}
            </Button>
          ) : null}
        </div>
      ))}
    </>
  )
}

/**
 * The project's open milestones in order, then No milestone (CEL-113). Any picked one matches, and each
 * counts with the other filters on, as the other sections do.
 */
function MilestoneFacet({ props, milestones }: { props: PanelProps; milestones: ReadonlyArray<Milestone> }) {
  const picked = props.state.filter.milestones
  const rows = milestoneRows(milestones, picked)
  if (rows.length === 0 && !picked.includes(NO_MILESTONE)) return <p className="px-2 text-xs text-faint">No milestones yet</p>
  const value = (key: string, name: string, shownIcon: ReactNode) => (
    <Value key={key} props={props} field="milestones" id={`milestone-${key}`} name={name} icon={shownIcon} checked={on(picked.includes(key))}
      toggle={(f) => ({ ...f, milestones: toggled(f.milestones, key) })} probe={{ milestones: [key] }} />
  )
  return (
    <>
      {rows.map((m) => value(milestoneKey(m.name), m.state === "closed" ? `${m.name} (closed)` : m.name, <MilestoneIcon aria-hidden className={icon} />))}
      {value(NO_MILESTONE, NO_MILESTONE_NAME, <CircleDashedIcon aria-hidden className={icon} />)}
    </>
  )
}
