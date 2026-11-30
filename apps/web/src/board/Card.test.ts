import type { BoardState } from "@cello/client/sync/applyEvents"
import type { Label, Priority, Status, Task } from "@cello/contract/entities"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CardBody } from "./Card.tsx"
import { showCardMilestone } from "./cardMilestone.ts"

const status: Status = {
  id: "todo", workspaceId: "w1", name: "Todo", category: "unstarted", position: "a0", color: "#999", hidden: false, createdAt: 1, updatedAt: 1, deletedAt: null,
}
const label = (id: string, name: string, extra: Partial<Label> = {}): Label => ({
  id, workspaceId: "w1", projectId: "p1", name, color: "#5e6ad2", group: "none", createdAt: 1, updatedAt: 1, archivedAt: null, ...extra,
})
const task = (id: string, number: number, extra: Partial<Task> = {}): Task => ({
  id, projectId: "p1", number, key: `CEL-${number}`, title: `Task ${number}`, description: "", statusId: "todo", priority: 0,
  position: "a0", dueDate: null, parentId: null, labelIds: [], createdByActorId: "me", updatedByActorId: null, commentCount: 0, lastCommentAt: null, version: 1, createdAt: 1, updatedAt: 1, archivedAt: null, ...extra,
})

const board: BoardState = {
  seq: 1,
  actors: {},
  workspaces: {},
  projects: {},
  statuses: { todo: status },
  labels: { bug: label("bug", "Bug"), old: label("old", "Old", { archivedAt: 5 }) },
  tasks: { t1: task("t1", 1, { title: "Plan the release" }) },
  documents: {}, milestones: {
    m3: { id: "m3", projectId: "p1", name: "M3", goal: "", targetDate: null, position: "a0", state: "open", closedAt: null, createdAt: 1, updatedAt: 1 },
  },
}

/** The card's markup. Tests read it as text: there is no DOM in the unit tests. */
const render = (t: Task) => renderToStaticMarkup(createElement(CardBody, { task: t, board }))
/** The text inside the first element that has `attr`, when it holds no other elements. */
const textAt = (html: string, attr: string) => html.match(new RegExp(`<[^>]*\\s${attr}(?:="[^"]*")?[^>]*>([^<]*)<`))?.[1]

describe("CardBody", () => {
  it("shows nothing in the priority slot when a task has no priority", () => {
    const html = render(task("t2", 2))
    expect(html).not.toContain("No priority")
    // With no priority, due date or labels, there is no empty chip row either.
    expect(html).not.toContain("data-card-chips")
  })

  it("shows the priority icon for priorities 1 to 4", () => {
    const names: Record<Exclude<Priority, 0>, string> = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" }
    for (const [priority, name] of Object.entries(names)) {
      const html = render(task("t2", 2, { priority: Number(priority) as Priority }))
      expect(html).toContain("data-card-chips")
      expect(html).toContain(`aria-label="${name}"`)
    }
  })

  it("shows open labels and leaves archived ones out", () => {
    const html = render(task("t2", 2, { labelIds: ["bug", "old"] }))
    expect(html).toContain(">Bug<")
    expect(html).not.toContain(">Old<")
  })

  it("shows its milestone as a chip after the labels (CEL-113), unless Display hides it", () => {
    const html = render(task("t2", 2, { milestoneId: "m3" }))
    expect(html).toContain("data-card-chips")
    expect(html).toMatch(/data-card-milestone[^>]*title="Milestone M3"/)
    expect(html).toContain(">M3<")
    expect(render(task("t3", 3))).not.toContain("data-card-milestone")
    showCardMilestone(false)
    try {
      const hidden = render(task("t2", 2, { milestoneId: "m3" }))
      expect(hidden).not.toContain("data-card-milestone")
      expect(hidden).not.toContain("data-card-chips")
    } finally {
      showCardMilestone(true)
    }
  })

  it("shows the parent breadcrumb after the key of a sub-task", () => {
    const html = render(task("t2", 2, { parentId: "t1" }))
    expect(textAt(html, "data-card-key")).toBe("CEL-2")
    expect(textAt(html, "data-card-parent")).toBe("Plan the release")
    expect(html).toContain('title="Sub-task of CEL-1 Plan the release"')
    expect(render(task("t3", 3))).not.toContain("data-card-parent")
  })

  it("titleLink wraps the title, so a card can be a container with its title as the link", () => {
    const html = renderToStaticMarkup(createElement(CardBody, {
      task: task("t2", 2, { title: "Ship it" }),
      board,
      titleLink: (title) => createElement("a", { href: "/CEL/2", "data-title-link": "" }, title),
    }))
    expect(html).toMatch(/<span[^>]*data-card-title[^>]*><a href="\/CEL\/2" data-title-link="">Ship it<\/a><\/span>/)
    expect(render(task("t2", 2))).not.toContain("<a ")
  })

  describe("who made it and who changed it last (CEL-5): the human reads You, an agent its source (CEL-232)", () => {
    const now = Date.now()
    const named: BoardState = {
      ...board,
      actors: {
        me: { id: "me", kind: "human", name: "Lucas N. Munhoz", client: null, color: "#5e6ad2", createdAt: 1 },
        t3: { id: "t3", kind: "agent", name: "Claude Code · T3 Code", client: "Claude Code", color: "#10b981", createdAt: 1 },
      },
    }
    const changed = task("t4", 4, { version: 3, updatedByActorId: "t3", updatedAt: now - 4 * 60_000 })
    const renderIn = (state: BoardState, t: Task) => renderToStaticMarkup(createElement(CardBody, { task: t, board: state }))

    it("says who created it and which source changed it last", () => {
      expect(textAt(renderIn(named, changed), "data-provenance")).toBe("You created · Claude Code · T3 Code changed 4 min ago")
      expect(textAt(renderIn(named, task("t5", 5)), "data-provenance")).toMatch(/^You created /)
    })

    it("a fresh comment: the line says who commented and when, next to how many comments it has", () => {
      const commented = { ...changed, version: 4, updatedAt: now - 5_000, commentCount: 3, lastCommentAt: now - 5_000 }
      const html = renderIn(named, commented)
      expect(textAt(html, "data-provenance")).toBe("You created · Claude Code · T3 Code commented just now")
      expect(html).toContain('data-comment-count="3"')
      expect(html).toContain('aria-label="3 comments"')
      expect(renderIn(named, { ...commented, commentCount: 1 })).toContain('aria-label="1 comment"')
      expect(renderIn(named, changed)).not.toContain("data-comment-count")
    })

    it("an old row keeps the name it was stored with", () => {
      const old: BoardState = { ...named, actors: { ...named.actors, t3: { ...named.actors["t3"]!, name: "claude-code" } } }
      expect(textAt(renderIn(old, changed), "data-provenance")).toBe("You created · claude-code changed 4 min ago")
    })
  })
})
