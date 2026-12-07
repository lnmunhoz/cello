// Chat home and centered thread (CEL-153, slice 6): empty home -> send -> centered thread with docked
// grouped list & Board switch, hidden column auto-open on touched tasks, clicking a task opens inside
// the docked pane, project following on writes, opening threads from home, Waiting for you badge,
// Open full <-> Dock to the board keeping one live thread, ⌘E off a board page -> /chat, narrow auto-rail,
// and plain-browser desktop-only page.
import * as fs from "node:fs"
import * as path from "node:path"
import type { ChatState } from "../packages/domain/src/chat.ts"
import { initialChatState } from "../packages/domain/src/chat.ts"
import {
  animationsSettled,
  caption,
  defaultWorkspace,
  expect,
  newCommandId,
  seedProject,
  test,
  uniqueKey,
} from "./fixtures.ts"
import type { Page } from "@playwright/test"
import { emit, installFakeChat, sentCommands } from "./fakeChat.ts"

const SHOTS_DIR = path.resolve(import.meta.dirname, "videos/evidence")
const SESSION_1 = "6f1c2a52-3b5e-4c43-9d8e-1a2b3c4d5e6f"
const SESSION_2 = "0b9e6a1c-8d7f-4e3a-b2c1-a1b2c3d4e5f6"
const SESSION_3 = "9c4d2e1f-5a6b-4d7e-8f9a-0b1c2d3e4f5a"


const setTheme = async (page: Page, dark: boolean) => {
  await page.evaluate((isDark) => {
    document.documentElement.classList.toggle("dark", isDark)
    try {
      localStorage.setItem("cello:theme", isDark ? "dark" : "light")
    } catch {
      // Storage can be blocked; the class set above still applies.
    }
  }, dark)
}

const snapPair = async (page: Page, name: string) => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true })
  await animationsSettled(page)
  const opts = { animations: "disabled" as const, style: "#e2e-caption, #e2e-cursor, .e2e-ripple { display: none !important; }" }
  await setTheme(page, false)
  await page.screenshot({ ...opts, path: path.join(SHOTS_DIR, `${name}-light.png`) })
  await setTheme(page, true)
  await page.screenshot({ ...opts, path: path.join(SHOTS_DIR, `${name}-dark.png`) })
  await setTheme(page, false)
}

const chatPanel = (page: Page) => page.locator('[data-side-panel="chat"]')
const chatToggle = (page: Page) => page.locator("[data-chat-toggle]")
const modE = process.platform === "darwin" ? "Meta+e" : "Control+e"

test("plain browser on /chat and /chat/$sessionId shows desktop-only page and no sidebar Chat row", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("BRCH")
  await seedProject(cello, "Browser chat", key)
  await page.goto("/chat")
  await expect(page.locator("[data-chat-desktop-only]")).toContainText("Chat runs in the desktop app")
  await expect(chatToggle(page)).toHaveCount(0)

  await page.goto(`/chat/${SESSION_1}`)
  await expect(page.locator("[data-chat-desktop-only]")).toContainText("Chat runs in the desktop app")
  await expect(chatToggle(page)).toHaveCount(0)
})

test("Chat home empty -> send -> centered thread with docked grouped list, Board switch, task open, and project follow", async ({
  page,
  cello,
}) => {
  const thaiKey = uniqueKey("DICT")
  const boxKey = uniqueKey("BOX")
  const thai = await seedProject(cello, "Dictionary", thaiKey)
  const box = await seedProject(cello, "box", boxKey)
  const { statuses } = await defaultWorkspace(cello)

  const seed = (projectId: string, statusName: string, title: string) =>
    cello.run((c) =>
      c["task.create"]({
        commandId: newCommandId(),
        projectId,
        statusId: statuses[statusName]!.id,
        title,
      }),
    )

  // Seed Dictionary tasks across Backlog (hidden), Todo, In Progress, and Done.
  const b1 = (await seed(thai.id, "Backlog", "Fuzzy match for romanized input")).result
  const b2 = (await seed(thai.id, "Backlog", "Search by tone (mid, low, falling, high, rising)")).result
  await seed(thai.id, "Backlog", "Pronunciation quiz mode")
  const t1 = (await seed(thai.id, "Todo", "Word page: audio for every example sentence")).result
  const t2 = (await seed(thai.id, "Todo", "Autocomplete flickers on slow 3G")).result
  const t3 = (await seed(thai.id, "Todo", "Dark mode for word cards")).result
  const p1 = (await seed(thai.id, "In Progress", "Bulk import of Royal Institute dictionary entries")).result
  await seed(thai.id, "Done", "Cache word pages at the edge")
  const box1 = (await seed(box.id, "Todo", "Verify nightly backup rotation")).result

  const readyEmpty: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
  }
  await installFakeChat(page, readyEmpty)

  await caption(page, "Chat home empty: centered composer, project picker, prompt chips, and quiet empty note")
  await page.goto(`/chat?project=${thaiKey}`)
  await expect(page.locator("[data-chat-home]")).toBeVisible()
  await expect(page.locator("[data-chat-home-empty]")).toContainText("No threads yet")
  await expect(page.locator("[data-chat-project-picker]")).toContainText("Dictionary")
  const composer = page.getByLabel("Message Cello chat")
  await expect(composer).toBeFocused()
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-home-empty")

  await caption(page, "Send from Chat home: the draft stays, locked, until the message lands; then the thread opens and the sidebar folds to its rail")
  await page.getByRole("button", { name: "File ideas in Backlog" }).click()
  // The chip puts the caret after its text on the next frame; type over it only once it has.
  await expect(composer).toHaveValue("File these ideas in Backlog: ")
  await expect(composer).toHaveJSProperty("selectionStart", "File these ideas in Backlog: ".length)
  await composer.fill("File these 2 ideas for Dictionary search: fuzzy match for romanized input, search by tone")
  await composer.press("Enter")
  await expect(composer).toBeDisabled()
  await expect(composer).toHaveValue("File these 2 ideas for Dictionary search: fuzzy match for romanized input, search by tone")

  await emit(page, { kind: "threadOpened", sessionId: SESSION_1, mode: "live", items: [] })
  await emit(page, {
    kind: "userMessage",
    id: "u1",
    text: "File these 2 ideas for Dictionary search: fuzzy match for romanized input, search by tone",
  })
  await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_1}`))
  await expect(page.locator(`[data-chat-centered="${SESSION_1}"]`)).toBeVisible()
  await expect(page.locator("aside[data-sidebar]")).toHaveAttribute("data-sidebar", "rail")

  const docked = page.locator("[data-chat-docked-board]")
  await expect(docked).toBeVisible()
  await expect(docked).toHaveAttribute("data-docked-project", thaiKey)
  await expect(docked).toHaveAttribute("data-docked-view", "list")

  // Emit committed creates in Backlog (hidden) + an open approval card moving Todo/In Progress tasks to Backlog.
  await emit(page, { kind: "toolStarted", toolUseId: "w-create", tool: "task_create", summary: "Creating 2 tasks" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-create",
    toolUseId: "w-create",
    title: "Create 2 tasks in Backlog",
    verb: "Create",
    rows: [
      { index: 0, key: null, title: b1.title, changes: [{ field: "column", from: null, to: "Backlog" }] },
      { index: 1, key: null, title: b2.title, changes: [{ field: "column", from: null, to: "Backlog" }] },
    ],
  })
  await emit(page, { kind: "approvalResolved", requestId: "req-create", outcome: "approved", kept: 2 })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "w-create",
    ok: true,
    summary: "Created 2 tasks in Backlog",
    commandIds: ["c:0:create", "c:1:create"],
    committed: ["c:0:create", "c:1:create"],
    items: {
      done: [
        { key: b1.key, title: b1.title, link: `cello://${b1.key}`, summary: `Created ${b1.key} in Backlog` },
        { key: b2.key, title: b2.title, link: `cello://${b2.key}`, summary: `Created ${b2.key} in Backlog` },
      ],
      failed: null,
      notRun: [],
    },
  })
  await emit(page, {
    kind: "delta",
    messageId: "m1",
    text: `Filed ${b1.key} and ${b2.key} in Backlog. Backlog is hidden on the Dictionary board, so it opens in the docked list.`,
  })
  await emit(page, { kind: "turnEnded", reason: "done" })

  // Follow-up turn proposing moves with an open approval card.
  await emit(page, {
    kind: "userMessage",
    id: "u2",
    text: "Anything in Todo or In Progress untouched for two weeks, put it back in Backlog",
  })
  await emit(page, { kind: "toolStarted", toolUseId: "r1", tool: "task_list", summary: "Listing tasks" })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "r1",
    ok: true,
    summary: `Looked at 7 tasks in ${thaiKey}`,
    commandIds: [],
    committed: [],
    items: null,
  })
  await emit(page, {
    kind: "delta",
    messageId: "m2",
    text: `Three haven't changed recently. ${t1.key} has audio work active, so I left it out.`,
  })
  await emit(page, { kind: "toolStarted", toolUseId: "w-move", tool: "task_update", summary: "Moving 3 tasks" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-move",
    toolUseId: "w-move",
    title: "Move 3 tasks to Backlog",
    verb: "Move",
    rows: [
      { index: 0, key: t2.key, title: t2.title, changes: [{ field: "column", from: "Todo", to: "Backlog" }] },
      { index: 1, key: t3.key, title: t3.title, changes: [{ field: "column", from: "Todo", to: "Backlog" }] },
      { index: 2, key: p1.key, title: p1.title, changes: [{ field: "column", from: "In Progress", to: "Backlog" }] },
    ],
  })
  await emit(page, {
    kind: "threads",
    threads: [{ sessionId: SESSION_1, title: "Tidy Dictionary Todo", updatedAt: Date.now() }],
  })

  await caption(page, "Docked grouped list: hidden Backlog auto-opens at top marked hidden on the board, touched rows tinted")
  const backlogGroup = docked.locator('[data-docked-group="Backlog"]')
  await expect(backlogGroup).toHaveAttribute("data-folded", "false")
  await expect(backlogGroup).toContainText("hidden on the board")
  await expect(docked.locator(`[data-docked-list] [data-task-key="${b1.key}"]`)).toHaveAttribute("data-chat-touched", "")
  await expect(docked.locator(`[data-docked-list] [data-task-key="${b2.key}"]`)).toHaveAttribute("data-chat-touched", "")
  await expect(docked.locator(`[data-docked-list] [data-task-key="${t2.key}"]`)).toHaveAttribute("data-chat-pending", "Backlog")
  await expect(page.locator("[data-chat-waiting-badge]")).toBeVisible()
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-home-centered-list")

  await caption(page, "Board view switch: shows hidden Backlog note with Show here and pending dashed cards")
  await docked.getByRole("radio", { name: "Board" }).click()
  await expect(docked).toHaveAttribute("data-docked-view", "board")
  const hiddenNote = docked.locator('[data-docked-hidden-note="Backlog"]')
  await expect(hiddenNote).toContainText("Backlog is hidden on this board")
  await expect(docked.locator(`[data-docked-card="${t2.key}"]`)).toHaveAttribute("data-chat-pending", "Backlog")
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-home-centered-board")

  await hiddenNote.getByRole("button", { name: "Show here" }).click()
  await expect(docked.locator('[data-docked-column="Backlog"]')).toBeVisible()
  await expect(docked.locator(`[data-docked-card="${b1.key}"]`)).toHaveAttribute("data-chat-touched", "")

  await caption(page, "Clicking a task key in chat opens it inside the docked board pane, not a third panel")
  await page.locator(`[data-chat-stream] [data-task-link="${b1.key}"]`).first().click()
  await expect(docked.locator(`[data-chat-docked-task="${b1.key}"]`)).toBeVisible()
  await expect(page.locator('[data-side-panel="viewer"]')).toHaveCount(0)
  await expect(page.locator(`[data-chat-task-chip="${b1.key}"]`)).toBeVisible()
  await docked.getByRole("button", { name: "Back to Dictionary" }).click()
  await expect(docked.locator(`[data-chat-docked-task="${b1.key}"]`)).toHaveCount(0)

  await caption(page, "Writes landing in another project follow both the docked board and composer picker to that project")
  await emit(page, { kind: "approvalResolved", requestId: "req-move", outcome: "cancelled", kept: 0 })
  await emit(page, { kind: "turnEnded", reason: "done" })
  await emit(page, { kind: "toolStarted", toolUseId: "w-box", tool: "task_update", summary: `Changed ${box1.key}` })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "w-box",
    ok: true,
    summary: `Changed ${box1.key}`,
    commandIds: ["c:0:upd"],
    committed: ["c:0:upd"],
    items: {
      done: [{ key: box1.key, title: box1.title, link: `cello://${box1.key}`, summary: `Changed ${box1.key}: priority high` }],
      failed: null,
      notRun: [],
    },
  })
  await expect(docked).toHaveAttribute("data-docked-project", boxKey)
  await expect(page.locator("[data-chat-project-picker]")).toContainText("box")
})

test("the docked board follows what a turn makes: a milestone opens with its page chip, a click in the pane leaves a Go to pill, write rows link (CEL-254)", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("FOLW")
  const project = await seedProject(cello, "Follow", key)
  const { statuses } = await defaultWorkspace(cello)
  const milestone = (await cello.run((c) => c["milestone.create"]({ commandId: newCommandId(), projectId: project.id, name: "Brainstorming", goal: "" }))).result
  const task = (
    await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: project.id, statusId: statuses["Todo"]!.id, title: "Sketch the flow" }))
  ).result
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
  })

  await page.goto(`/chat?project=${key}`)
  const composer = page.getByLabel("Message Cello chat")
  await composer.fill("Make a Brainstorming milestone")
  await composer.press("Enter")
  await emit(page, { kind: "threadOpened", sessionId: SESSION_3, mode: "live", items: [] })
  await emit(page, { kind: "userMessage", id: "u1", text: "Make a Brainstorming milestone" })
  const docked = page.locator("[data-chat-docked-board]")
  await expect(docked).toHaveAttribute("data-docked-view", "list")
  await expect(docked.locator("[data-chat-follow]").getByRole("switch")).toBeChecked()

  await caption(page, "A turn that made a milestone: the docked board opens it at turn end, and the chat's page becomes it")
  await emit(page, { kind: "toolStarted", toolUseId: "w-m", tool: "milestone_save", summary: "Creating milestone" })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "w-m",
    ok: true,
    summary: "Created milestone Brainstorming",
    commandIds: ["c:m"],
    committed: ["c:m"],
    items: null,
    ref: { kind: "milestone", id: milestone.id, projectKey: key, name: "Brainstorming", created: true },
  })
  await expect(docked).toHaveAttribute("data-docked-view", "list")
  await emit(page, { kind: "turnEnded", reason: "done" })
  await expect(docked).toHaveAttribute("data-docked-view", "milestone")
  await expect(docked.locator(`[data-chat-docked-milestone="${milestone.id}"]`)).toContainText("Brainstorming")
  await expect(page.locator('[data-chat-page-chip="milestone"]')).toContainText("Brainstorming")
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-home-follow-milestone")

  await composer.fill("Add a task to it")
  await composer.press("Enter")
  // The draft clears only once the send command is out, so it's there by now.
  await expect(composer).toHaveValue("")
  expect((await sentCommands(page)).filter((c) => c.kind === "send").at(-1)).toMatchObject({
    text: "Add a task to it",
    page: { kind: "milestone", id: milestone.id },
  })

  await caption(page, "The user clicked in the pane during the turn: no jump, a Go to pill instead")
  await emit(page, { kind: "userMessage", id: "u2", text: "Add a task to it" })
  // A click on the pane's title: unlike mouse.wheel, Playwright waits for a click to be handled.
  await docked.locator(`[data-chat-docked-milestone="${milestone.id}"] header h2`).click()
  await emit(page, { kind: "toolStarted", toolUseId: "w-t", tool: "task_create", summary: "Creating 1 task" })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "w-t",
    ok: true,
    summary: `Created ${task.key}`,
    commandIds: ["c:t"],
    committed: ["c:t"],
    items: { done: [{ key: task.key, title: task.title, link: `cello://${task.key}`, summary: `Created ${task.key} in Todo` }], failed: null, notRun: [] },
  })
  await emit(page, { kind: "turnEnded", reason: "done" })
  const pill = docked.locator("[data-chat-follow-pill]")
  await expect(pill).toContainText(`Go to ${task.key}`)
  await expect(docked).toHaveAttribute("data-docked-view", "milestone")
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-home-follow-pill")
  await pill.getByRole("button").click()
  await expect(docked.locator(`[data-chat-docked-task="${task.key}"]`)).toBeVisible()
  await expect(pill).toHaveCount(0)

  await caption(page, "The milestone's write row is a link that opens it in the docked board")
  await page.locator('[data-chat-stream] [data-chat-write-ref="milestone"]').click()
  await expect(docked.locator(`[data-chat-docked-milestone="${milestone.id}"]`)).toBeVisible()
})

test("Chat home with threads, Waiting for you badge, opening a thread, Open full <-> Dock to the board, ⌘E off board, and narrow rail", async ({
  page,
  cello,
}) => {
  const thaiKey = uniqueKey("HOME")
  const thai = await seedProject(cello, "Dictionary", thaiKey)
  const { statuses } = await defaultWorkspace(cello)
  const t1 = (
    await cello.run((c) =>
      c["task.create"]({
        commandId: newCommandId(),
        projectId: thai.id,
        statusId: statuses["Todo"]!.id,
        title: "Autocomplete flickers on slow 3G",
      }),
    )
  ).result

  const now = Date.now()
  const waitingState: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [
      { sessionId: SESSION_1, title: "Tidy Dictionary Todo", updatedAt: now - 30_000 },
      { sessionId: SESSION_2, title: "Plan the box backup tasks", updatedAt: now - 3 * 3_600_000 },
      { sessionId: SESSION_3, title: "Which Cello tasks have no milestone?", updatedAt: now - 2 * 86_400_000 },
    ],
    items: [
      { kind: "user", text: "Move the stale search task to Backlog" },
      {
        kind: "tool",
        toolUseId: "w0",
        tool: "task_update",
        summary: `Changed ${t1.key}`,
        ok: true,
        items: {
          done: [{ key: t1.key, title: t1.title, link: `cello://${t1.key}`, summary: `Changed ${t1.key}: priority low` }],
          failed: null,
          notRun: [],
        },
      },
      { kind: "assistant", id: "m1", text: `Updated ${t1.key}. Want me to move it to Backlog too?` },
    ],
    running: false,
    openCard: {
      kind: "approvalRequested",
      requestId: "req-wait",
      toolUseId: "w-wait",
      title: `Move ${t1.key} to Backlog`,
      verb: "Move",
      rows: [{ index: 0, key: t1.key, title: t1.title, changes: [{ field: "column", from: "Todo", to: "Backlog" }] }],
    },
  }
  await installFakeChat(page, waitingState)

  await caption(page, "⌘E off a board page (/settings) opens Chat home with Waiting for you badge on sidebar and thread row")
  await page.goto("/settings")
  await expect(page.locator("[data-chat-waiting-badge]")).toBeVisible()
  await page.keyboard.press(modE)
  await expect(page).toHaveURL(/\/chat$/)
  await expect(page.locator("[data-chat-home]")).toBeVisible()
  const row1 = page.locator(`[data-chat-home-thread="${SESSION_1}"]`)
  await expect(row1).toContainText("Tidy Dictionary Todo")
  await expect(row1).toContainText("1 change")
  await expect(row1.locator("[data-chat-thread-waiting]")).toHaveText("Waiting for you")
  // Other threads omit changes count and have no project dots.
  const row2 = page.locator(`[data-chat-home-thread="${SESSION_2}"]`)
  await expect(row2).toContainText("Plan the box backup tasks")
  await expect(row2).not.toContainText("No changes")
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-home-threads")

  await caption(page, "Opening the live thread from Chat home navigates without a second openThread query")
  await row1.click()
  await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_1}`))
  await expect(page.locator('[data-chat-approval-card="req-wait"]')).toBeVisible()
  expect((await sentCommands(page)).filter((c) => c.kind === "openThread")).toHaveLength(0)

  await caption(page, "Dock to the board -> board page with panel open; Open full -> centered thread, zero openThread calls")
  await page.getByRole("button", { name: "Dock to the board" }).click()
  await expect(page).toHaveURL(new RegExp(`/${thaiKey}/issues$`))
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()
  await expect(panel.locator('[data-chat-approval-card="req-wait"]')).toBeVisible()
  expect((await sentCommands(page)).filter((c) => c.kind === "openThread")).toHaveLength(0)

  await panel.getByRole("button", { name: "Open full" }).click()
  await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_1}`))
  await expect(page.locator('[data-chat-approval-card="req-wait"]')).toBeVisible()
  expect((await sentCommands(page)).filter((c) => c.kind === "openThread")).toHaveLength(0)

  await caption(page, "While a thread waits on its card, Home's Send and opening another thread wait, with a link to it")
  await page.getByRole("link", { name: "Chat", exact: true }).click()
  await expect(page).toHaveURL(/\/chat(\?|$)/)
  await page.getByLabel("Message Cello chat").fill("What's stuck?")
  await expect(page.locator("[data-chat-composer-notice]")).toHaveText("Finish or stop Tidy Dictionary Todo first")
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled()
  await page.locator(`[data-chat-home-thread="${SESSION_2}"]`).click()
  await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_2}`))
  await expect(page.locator("[data-chat-open-busy]")).toContainText("Finish or stop Tidy Dictionary Todo first to open this one.")
  expect((await sentCommands(page)).filter((c) => c.kind === "openThread")).toHaveLength(0)

  await caption(page, "Once that card is decided, the thread at this address opens")
  await emit(page, { kind: "approvalResolved", requestId: "req-wait", outcome: "cancelled", kept: 0 })
  await expect(page.getByRole("status").filter({ hasText: "Opening thread…" })).toBeVisible()
  await emit(page, {
    kind: "threadOpened",
    sessionId: SESSION_2,
    mode: "live",
    items: [
      { kind: "user", text: "Plan the box backup tasks" },
      { kind: "assistant", id: "m9", text: "Nightly SQLite backups are verified." },
    ],
  })
  await expect(page.locator('[data-chat-item="assistant"]')).toContainText("Nightly SQLite backups are verified.")
  expect((await sentCommands(page)).filter((c) => c.kind === "openThread")).toEqual([{ kind: "openThread", sessionId: SESSION_2 }])

  await caption(page, "Narrow width (1024px) with both docked chat panel and viewer open collapses sidebar to rail")
  await page.getByRole("button", { name: "Dock to the board" }).click()
  await expect(page).toHaveURL(new RegExp(`/${thaiKey}/issues$`))
  await expect(chatPanel(page)).toBeVisible()
  await expect(page.locator("aside[data-sidebar]")).toHaveAttribute("data-sidebar", "expanded")

  // Open a task panel beside chat, then shrink to 1024px -> sidebar auto-collapses to rail.
  await page.locator(`[data-task-key="${t1.key}"]`).first().click()
  await expect(page.getByRole("complementary", { name: `${t1.key} details` })).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(page.locator("aside[data-sidebar]")).toHaveAttribute("data-sidebar", "rail")
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-narrow-rail")
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator("aside[data-sidebar]")).toHaveAttribute("data-sidebar", "expanded")

  // With panel closed on a board page, clicking Chat in the sidebar opens Chat home.
  await page.keyboard.press(modE)
  await expect(chatPanel(page)).toHaveCount(0)
  await chatToggle(page).click()
  await expect(page).toHaveURL(new RegExp(`/chat\\?project=${thaiKey}$`))
})

/** The element's left and right edges, in px. */
const edges = async (locator: ReturnType<Page["locator"]>) => {
  const box = (await locator.boundingBox())!
  return { left: box.x, right: box.x + box.width }
}

test("Chat side: left of the board by default on a project page and Chat home, the panel's Move button and Settings switch it, a task opens between the board and a right-hand chat", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("SIDE")
  const project = await seedProject(cello, "Dictionary", key)
  const { statuses } = await defaultWorkspace(cello)
  for (const title of ["Autocomplete flickers on slow 3G", "Dark mode for word cards"]) {
    await cello.run((c) =>
      c["task.create"]({ commandId: newCommandId(), projectId: project.id, statusId: statuses["Todo"]!.id, title }),
    )
  }
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [{ sessionId: SESSION_1, title: "Tidy Dictionary Todo", updatedAt: Date.now() - 60_000 }],
    items: [
      { kind: "user", text: "What's in Todo?" },
      { kind: "assistant", id: "m1", text: `Two tasks: ${key}-1 and ${key}-2.` },
    ],
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  // The board's area in the page's grid (its columns may run on under a panel, as they always have).
  const board = page.locator("[data-project-page]")
  const taskPane = page.getByRole("complementary", { name: `${key}-1 details` })

  await caption(page, "By default the chat opens left of the board, its resize handle on the edge facing the board")
  await page.goto(`/${key}/issues`)
  await expect(page.locator("[data-column]").first()).toBeVisible()
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toHaveAttribute("data-chat-side", "left")
  await animationsSettled(page)
  const chatLeft = await edges(panel)
  expect(chatLeft.right).toBeLessThanOrEqual((await edges(board)).left)
  const handle = await edges(panel.getByRole("separator", { name: "Resize chat" }))
  expect(Math.abs((handle.left + handle.right) / 2 - chatLeft.right)).toBeLessThan(6)
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-side-left")

  await caption(page, "An open task sits on the far right, past the board")
  await page.locator(`[data-task-key="${key}-1"]`).first().click()
  await expect(taskPane).toBeVisible()
  await animationsSettled(page)
  expect((await edges(board)).right).toBeLessThanOrEqual((await edges(taskPane)).left)
  expect((await edges(taskPane)).right).toBeGreaterThan(1430)
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-side-left-task")

  await caption(page, "At 1024px the sidebar folds to its rail and the order holds, with the task pane and without")
  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(page.locator("aside[data-sidebar]")).toHaveAttribute("data-sidebar", "rail")
  expect((await edges(panel)).right).toBeLessThanOrEqual((await edges(board)).left)
  await snapPair(page, "chat-side-left-task-1024")
  await taskPane.getByRole("button", { name: /^Close/ }).click()
  await expect(taskPane).toHaveCount(0)
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-side-left-1024")
  await page.setViewportSize({ width: 1440, height: 900 })

  await caption(page, "Move chat to the right, from the panel's header: the same chat, now right of the board")
  await panel.getByRole("button", { name: "Move chat to the right" }).click()
  await expect(panel).toHaveAttribute("data-chat-side", "right")
  await expect(panel.locator('[data-chat-item="assistant"]')).toContainText("Two tasks")
  expect((await edges(board)).right).toBeLessThanOrEqual((await edges(panel)).left)
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-side-right")
  await page.locator(`[data-task-key="${key}-1"]`).first().click()
  await expect(taskPane).toBeVisible()
  await animationsSettled(page)
  // The chat keeps the right edge; the task opens between the board and the chat.
  expect((await edges(board)).right).toBeLessThanOrEqual((await edges(taskPane)).left)
  expect((await edges(taskPane)).right).toBeLessThanOrEqual((await edges(panel)).left)
  expect((await edges(panel)).right).toBeGreaterThan(1430)
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-side-right-task")

  await caption(page, "Open full: on Chat home the docked board takes the left and the chat the right")
  await panel.getByRole("button", { name: "Open full" }).click()
  await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_1}`))
  const docked = page.locator("[data-chat-docked-board]")
  const composer = page.getByLabel("Message Cello chat")
  await expect(docked).toBeVisible()
  expect((await edges(docked)).right).toBeLessThanOrEqual((await edges(composer)).left)
  await expect(page.getByRole("button", { name: "Dock to the board" })).toBeVisible()
  // Hide board's icon folds toward the board's own edge: the left one here.
  const hideIcon = docked.getByRole("button", { name: "Hide board" }).locator("svg")
  await expect(hideIcon).toHaveClass(/panel-left-close/)

  await caption(page, "Settings → Chat → Chat side: Left puts the chat back, on Chat home too")
  await page.goto("/settings")
  const sides = page.getByRole("radiogroup", { name: "Chat side" })
  await expect(sides.getByRole("radio", { name: "Right" })).toHaveAttribute("aria-checked", "true")
  await sides.getByRole("radio", { name: "Left" }).click()
  await expect(sides.getByRole("radio", { name: "Left" })).toHaveAttribute("aria-checked", "true")
  await page.goto(`/chat/${SESSION_1}?project=${key}`)
  await expect(docked).toBeVisible()
  expect((await edges(composer)).right).toBeLessThanOrEqual((await edges(docked)).left)
  await expect(hideIcon).toHaveClass(/panel-right-close/)
})

test("Chat home failures: a send that fails keeps the draft with Try again, a bad or rejected address says it can't open, an unknown ?project reads as All projects", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("FAIL")
  await seedProject(cello, "Dictionary", key)
  const ready: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    threads: [{ sessionId: SESSION_2, title: "Plan the box backup tasks", updatedAt: Date.now() - 3_600_000 }],
  }
  await installFakeChat(page, ready)

  await caption(page, "An address naming no project reads as All projects, in the picker and the dock")
  await page.goto("/chat?project=GONE")
  await expect(page.locator("[data-chat-home]")).toBeVisible()
  await expect(page.locator("[data-chat-project-picker]")).toContainText("All projects")
  await expect(page.locator("[data-chat-approval-mode]")).toHaveAttribute("data-chat-approval-mode", "ask")

  await caption(page, "A send that fails keeps the draft and shows why, with Try again")
  const composer = page.getByLabel("Message Cello chat")
  await composer.fill("What's in progress, and what's stuck?")
  await composer.press("Enter")
  await expect(composer).toBeDisabled()
  await emit(page, { kind: "error", error: "overloaded", message: "Claude is overloaded right now.", resetsAt: null })
  const homeError = page.locator("[data-chat-home-error]")
  await expect(homeError).toContainText("Claude is overloaded right now.")
  await expect(composer).toBeEnabled()
  await expect(composer).toHaveValue("What's in progress, and what's stuck?")
  await expect(page).toHaveURL(/\/chat\?project=GONE$/)
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-home-send-failed")
  const sendsBefore = (await sentCommands(page)).filter((c) => c.kind === "send").length
  await homeError.getByRole("button", { name: "Try again" }).click()
  expect((await sentCommands(page)).filter((c) => c.kind === "send")).toHaveLength(sendsBefore + 1)
  await expect(homeError).toHaveCount(0)

  await caption(page, "An address that isn't a thread's says so, with Back to chat, and asks for nothing")
  await page.goto("/chat/not-a-thread")
  const failed = page.locator("[data-chat-open-failed]")
  await expect(failed).toContainText("Couldn't open this thread. This address doesn't name one.")
  expect((await sentCommands(page)).filter((c) => c.kind === "openThread")).toHaveLength(0)
  await failed.getByRole("link", { name: "Back to chat" }).click()
  await expect(page.locator("[data-chat-home]")).toBeVisible()

  await caption(page, "A thread the host can't open says why, with Try again and Back to chat")
  await page.locator(`[data-chat-home-thread="${SESSION_2}"]`).click()
  await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_2}`))
  await expect(page.getByRole("status").filter({ hasText: "Opening thread…" })).toBeVisible()
  await emit(page, { kind: "error", error: "other", message: "That thread is gone from this Mac.", resetsAt: null })
  await expect(failed).toContainText("Couldn't open this thread. That thread is gone from this Mac.")
  await expect(failed.getByRole("link", { name: "Back to chat" })).toBeVisible()
  await page.mouse.move(0, 0)
  await snapPair(page, "chat-open-failed")
  await failed.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Opening thread…" })).toBeVisible()
  expect((await sentCommands(page)).filter((c) => c.kind === "openThread")).toEqual([
    { kind: "openThread", sessionId: SESSION_2 },
    { kind: "openThread", sessionId: SESSION_2 },
  ])
})
