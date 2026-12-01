import type { BoardState } from "@cello/client/sync/applyEvents"
import { listGroups, type ListGroup } from "@cello/client/sync/list"
import type { ApprovalRequested, ChatItem } from "@cello/domain/chat"
import { describe, expect, it } from "vitest"
import {
  committedWriteCount,
  dockedFolds,
  hiddenTouchedSummary,
  holdsTouched,
  latestWriteRef,
  parseChatSearch,
  pendingColumnTargetsOf,
  readDockedView,
  resolveDockedProject,
  syncDockedProject,
  syncTouched,
  touchedActionLabel,
  touchedTasksOf,
  UNTOUCHED,
} from "./chatHomeState.ts"
import { isCollapsed } from "../list/rows.ts"

const makeBoard = (): BoardState => ({
  seq: 1,
  actors: {
    a1: { id: "a1", kind: "human", name: "You", client: null, color: "#5e6ad2", createdAt: 1 },
    a2: { id: "a2", kind: "agent", name: "Cello chat", client: null, color: "#14B8A6", createdAt: 1 },
  },
  workspaces: {
    w1: { id: "w1", name: "Personal", slug: "personal", position: "a0", archivedAt: null, createdAt: 1, updatedAt: 1 },
  },
  projects: {
    p1: { id: "p1", workspaceId: "w1", key: "THAI", name: "ThaiLookup", color: "#8B5CF6", description: "", repoPath: null, archivedAt: null, createdAt: 1, updatedAt: 1 },
    p2: { id: "p2", workspaceId: "w1", key: "BOX", name: "box", color: "#3B82F6", description: "", repoPath: null, archivedAt: null, createdAt: 1, updatedAt: 1 },
  },
  statuses: {
    sBacklog: { id: "sBacklog", workspaceId: "w1", name: "Backlog", category: "backlog", color: "#9CA3AF", position: "a0", hidden: true, deletedAt: null, createdAt: 1, updatedAt: 1 },
    sTodo: { id: "sTodo", workspaceId: "w1", name: "Todo", category: "unstarted", color: "#6B7280", position: "a1", hidden: false, deletedAt: null, createdAt: 1, updatedAt: 1 },
    sProg: { id: "sProg", workspaceId: "w1", name: "In Progress", category: "started", color: "#F59E0B", position: "a2", hidden: false, deletedAt: null, createdAt: 1, updatedAt: 1 },
    sDone: { id: "sDone", workspaceId: "w1", name: "Done", category: "completed", color: "#10B981", position: "a3", hidden: false, deletedAt: null, createdAt: 1, updatedAt: 1 },
    sCanceled: { id: "sCanceled", workspaceId: "w1", name: "Canceled", category: "canceled", color: "#6B7280", position: "a4", hidden: true, deletedAt: null, createdAt: 1, updatedAt: 1 },
  },
  tasks: {
    t1: {
      id: "t1",
      projectId: "p1",
      number: 52,
      key: "THAI-52",
      title: "Fuzzy match for romanized input",
      description: "",
      statusId: "sBacklog",
      priority: 0,
      dueDate: null,
      position: "a0",
      parentId: null,
      milestoneId: null,
      labelIds: [],
      commentCount: 0,
      lastCommentAt: null,
      version: 1,
      createdByActorId: "a2",
      updatedByActorId: "a2",
      archivedAt: null,
      createdAt: 10,
      updatedAt: 10,
    },
    t2: {
      id: "t2",
      projectId: "p1",
      number: 39,
      key: "THAI-39",
      title: "Word page audio",
      description: "",
      statusId: "sTodo",
      priority: 2,
      dueDate: null,
      position: "a0",
      parentId: null,
      milestoneId: null,
      labelIds: [],
      commentCount: 0,
      lastCommentAt: null,
      version: 1,
      createdByActorId: "a1",
      updatedByActorId: "a1",
      archivedAt: null,
      createdAt: 5,
      updatedAt: 5,
    },
    t3: {
      id: "t3",
      projectId: "p1",
      number: 38,
      key: "THAI-38",
      title: "Rank exact matches",
      description: "",
      statusId: "sProg",
      priority: 3,
      dueDate: null,
      position: "a0",
      parentId: null,
      milestoneId: null,
      labelIds: [],
      commentCount: 0,
      lastCommentAt: null,
      version: 1,
      createdByActorId: "a1",
      updatedByActorId: "a1",
      archivedAt: null,
      createdAt: 4,
      updatedAt: 4,
    },
    t4: {
      id: "t4",
      projectId: "p1",
      number: 12,
      key: "THAI-12",
      title: "Old canceled idea",
      description: "",
      statusId: "sCanceled",
      priority: 0,
      dueDate: null,
      position: "a0",
      parentId: null,
      milestoneId: null,
      labelIds: [],
      commentCount: 0,
      lastCommentAt: null,
      version: 1,
      createdByActorId: "a1",
      updatedByActorId: "a1",
      archivedAt: null,
      createdAt: 1,
      updatedAt: 1,
    },
  },
  labels: {},
  milestones: {},
  documents: {},
})

describe("chatHomeState: touched keys, project following, and docked grouped list", () => {
  it("extracts touched tasks from write rows' done keys (latest write wins) and counts committed writes", () => {
    const items: ChatItem[] = [
      { kind: "user", text: "File ideas and move THAI-39" },
      { kind: "tool", toolUseId: "r1", tool: "task_list", summary: "Looked at 4 tasks", ok: true, items: null },
      {
        kind: "tool",
        toolUseId: "w1",
        tool: "task_create",
        summary: "Created 2 tasks",
        ok: true,
        items: {
          done: [
            { key: "thai-52", title: "Fuzzy match", link: "cello://THAI-52", summary: "Created THAI-52 in Backlog" },
            { key: "THAI-53", title: "Search by tone", link: "cello://THAI-53", summary: "Created THAI-53 in Backlog" },
          ],
          failed: { key: "THAI-54", message: "failed" },
          notRun: ["THAI-55"],
        },
      },
      {
        kind: "tool",
        toolUseId: "w2",
        tool: "task_change",
        summary: "Moved THAI-52",
        ok: true,
        items: {
          done: [
            { key: "THAI-52", title: "Fuzzy match", link: "cello://THAI-52", summary: "Moved THAI-52 to Todo", movedTo: "Todo" },
          ],
          failed: null,
          notRun: [],
        },
      },
    ]

    const touched = touchedTasksOf(items)
    expect([...touched.keys()]).toEqual(["THAI-52", "THAI-53"])
    expect(touched.get("THAI-52")?.action).toBe("Moved")
    expect(touched.get("THAI-53")?.action).toBe("Created")
    expect(touched.has("THAI-54")).toBe(false)
    expect(touched.has("THAI-55")).toBe(false)
    expect(committedWriteCount(items)).toBe(3)
  })

  it("keeps the touched tasks while a reply streams, and rebuilds them when a write's result lands", () => {
    const write: ChatItem = {
      kind: "tool",
      toolUseId: "w1",
      tool: "task_create",
      summary: "Created THAI-52",
      ok: true,
      items: {
        done: [{ key: "THAI-52", title: "Fuzzy", link: "cello://THAI-52", summary: "Created THAI-52 in Backlog" }],
        failed: null,
        notRun: [],
      },
    }
    const first = syncTouched(UNTOUCHED, [{ kind: "user", text: "File it" }, write])
    expect([...first.touched.keys()]).toEqual(["THAI-52"])

    // A streamed delta makes a new items array and a new assistant item; the write rows are the same.
    const streamed = syncTouched(first, [{ kind: "user", text: "File it" }, write, { kind: "assistant", id: "m1", text: "Done" }])
    expect(streamed).toBe(first)

    const moved: ChatItem = {
      kind: "tool",
      toolUseId: "w2",
      tool: "task_change",
      summary: "Moved THAI-52",
      ok: true,
      items: {
        done: [{ key: "THAI-52", title: "Fuzzy", link: "cello://THAI-52", summary: "Moved THAI-52 to Todo", movedTo: "Todo" }],
        failed: null,
        notRun: [],
      },
    }
    const next = syncTouched(streamed, [write, moved])
    expect(next).not.toBe(first)
    expect(next.touched.get("THAI-52")?.action).toBe("Moved")
    expect(syncTouched(next, [])).toEqual(UNTOUCHED)
  })

  it("maps write tool names and summaries to concise action labels", () => {
    expect(touchedActionLabel("task_create", "Created THAI-1 in Backlog")).toBe("Created")
    expect(touchedActionLabel("task_change", "Moved THAI-1 to Todo")).toBe("Moved")
    expect(touchedActionLabel("task_change", "Changed THAI-1: priority high")).toBe("Changed")
    expect(touchedActionLabel("task_comment", "Commented on THAI-1")).toBe("Commented")
    expect(touchedActionLabel("task_archive", "Archived THAI-1")).toBe("Archived")
  })

  it("finds the latest write's project key and ignores unknown projects", () => {
    const valid = new Set(["THAI", "BOX"])
    const items: ChatItem[] = [
      {
        kind: "tool",
        toolUseId: "w1",
        tool: "task_create",
        summary: "Created THAI-52",
        ok: true,
        items: {
          done: [{ key: "THAI-52", title: "Fuzzy", link: "cello://THAI-52", summary: "Created THAI-52" }],
          failed: null,
          notRun: [],
        },
      },
      {
        kind: "tool",
        toolUseId: "w2",
        tool: "task_change",
        summary: "Moved BOX-2",
        ok: true,
        items: {
          done: [
            { key: "BOX-2", title: "Backups", link: "cello://BOX-2", summary: "Moved BOX-2 to Todo" },
            { key: "GONE-9", title: "Deleted project", link: "cello://GONE-9", summary: "Moved GONE-9 to Todo" },
          ],
          failed: null,
          notRun: [],
        },
      },
    ]

    expect(latestWriteRef(items, valid)).toEqual({ id: "w2:BOX-2", key: "BOX-2", projectKey: "BOX" })
    expect(latestWriteRef([], valid)).toBeNull()
  })

  it("follows new writes to another project while letting manual picks hold until the next new write", () => {
    const valid = new Set(["THAI", "BOX"])
    const firstWrite = { id: "w1:THAI-52", key: "THAI-52", projectKey: "THAI" }
    const secondWrite = { id: "w2:BOX-2", key: "BOX-2", projectKey: "BOX" }

    // Initial write sets project and records seenWriteId.
    const afterFirst = syncDockedProject({ key: "THAI", seenWriteId: null }, { latestWrite: firstWrite, validKeys: valid })
    expect(afterFirst).toEqual({ key: "THAI", seenWriteId: "w1:THAI-52" })

    // A write in BOX switches the docked project to BOX.
    const afterBox = syncDockedProject(afterFirst, { latestWrite: secondWrite, validKeys: valid })
    expect(afterBox).toEqual({ key: "BOX", seenWriteId: "w2:BOX-2" })

    // User manually picks THAI after the BOX write; same seenWriteId does not yank it back to BOX.
    const manualBack = { key: "THAI", seenWriteId: afterBox.seenWriteId }
    expect(syncDockedProject(manualBack, { latestWrite: secondWrite, validKeys: valid })).toBe(manualBack)

    // A later write in BOX with a new id follows BOX again.
    const thirdWrite = { id: "w3:BOX-3", key: "BOX-3", projectKey: "BOX" }
    expect(syncDockedProject(manualBack, { latestWrite: thirdWrite, validKeys: valid })).toEqual({
      key: "BOX",
      seenWriteId: "w3:BOX-3",
    })
  })

  it("resolves fallback docked project from picked key, latest write, open card, or first project", () => {
    const projects = [{ key: "THAI" }, { key: "BOX" }]
    const card: ApprovalRequested = {
      kind: "approvalRequested",
      requestId: "r1",
      toolUseId: "tu1",
      title: "Move BOX-1 to Todo",
      verb: "Move",
      rows: [{ index: 0, key: "BOX-1", title: "Backups", changes: [{ field: "column", from: "Backlog", to: "Todo" }] }],
    }
    expect(resolveDockedProject({ pickedKey: "BOX", latestWrite: null, openCard: null, projects })).toBe("BOX")
    expect(resolveDockedProject({ pickedKey: null, latestWrite: { projectKey: "BOX" }, openCard: null, projects })).toBe("BOX")
    expect(resolveDockedProject({ pickedKey: null, latestWrite: null, openCard: card, projects })).toBe("BOX")
    expect(resolveDockedProject({ pickedKey: null, latestWrite: null, openCard: null, projects })).toBe("THAI")
    expect(resolveDockedProject({ pickedKey: null, latestWrite: null, openCard: null, projects: [] })).toBeNull()
  })

  it("opens hidden columns in the docked grouped list when the chat touched tasks there, in natural position", () => {
    const board = makeBoard()
    const groupsFor = (touched: ReadonlySet<string>) => listGroups(board, "w1", "p1", { inPlace: (g) => holdsTouched(g, touched) })
    const folded = (groups: ListGroup[], name: string, touched: ReadonlySet<string>, chosen: Record<string, boolean> = {}) =>
      isCollapsed(groups.find((g) => g.status.name === name)!, dockedFolds(groups, chosen, touched), null)

    const touchedNone = new Set<string>()
    const groupsNone = groupsFor(touchedNone)
    // Untouched: visible first (Todo, In Progress, Done), then hidden (Backlog, Canceled), both hidden collapsed.
    expect(groupsNone.map((g) => g.status.name)).toEqual(["Todo", "In Progress", "Done", "Backlog", "Canceled"])
    expect(folded(groupsNone, "Backlog", touchedNone)).toBe(true)
    expect(folded(groupsNone, "Todo", touchedNone)).toBe(false)

    // Touched THAI-52 in Backlog: Backlog moves to its natural position (first) and starts open; Canceled stays folded at end.
    const touchedBacklog = new Set(["THAI-52"])
    const groupsTouched = groupsFor(touchedBacklog)
    expect(groupsTouched.map((g) => g.status.name)).toEqual(["Backlog", "Todo", "In Progress", "Done", "Canceled"])
    expect(folded(groupsTouched, "Backlog", touchedBacklog)).toBe(false)
    expect(folded(groupsTouched, "Canceled", touchedBacklog)).toBe(true)
    // User explicitly collapsing Backlog wins over touched default.
    expect(folded(groupsTouched, "Backlog", touchedBacklog, { sBacklog: true })).toBe(true)

    // Board view summary reports hidden columns that hold touched tasks.
    const hiddenSummary = hiddenTouchedSummary(board, "w1", "p1", touchedBacklog)
    expect(hiddenSummary).toHaveLength(1)
    expect(hiddenSummary[0]?.status.name).toBe("Backlog")
    expect(hiddenSummary[0]?.total).toBe(1)
    expect(hiddenSummary[0]?.touched).toBe(1)
  })

  it("extracts pending column targets from an open approval card and parses chat search & view storage", () => {
    const card: ApprovalRequested = {
      kind: "approvalRequested",
      requestId: "r1",
      toolUseId: "tu1",
      title: "Move 2 tasks to Backlog",
      verb: "Move",
      rows: [
        { index: 0, key: "thai-39", title: "Audio", changes: [{ field: "column", from: "Todo", to: "Backlog" }] },
        { index: 1, key: null, title: "New task", changes: [{ field: "column", from: null, to: "Backlog" }] },
      ],
    }
    const pending = pendingColumnTargetsOf(card)
    expect(pending.get("THAI-39")).toBe("Backlog")
    expect(pending.size).toBe(1)
    expect(pendingColumnTargetsOf(null).size).toBe(0)

    expect(readDockedView(null)).toBe("list")
    expect(readDockedView("board")).toBe("board")
    expect(readDockedView("list")).toBe("list")
    expect(readDockedView("other")).toBe("list")

    expect(parseChatSearch({ project: "thai" })).toEqual({ project: "THAI" })
    expect(parseChatSearch({ project: "bad key!" })).toEqual({})
    expect(parseChatSearch({})).toEqual({})
  })
})
