// Docked Cello chat panel (CEL-153, slice 4): states, streaming, folded lookups, live task keys,
// project picker, threads menu (list, search, inline rename, immediate delete, read-only & expired),
// keyboard shortcuts (⌘E / Ctrl+E, Esc), resize/open persistence, and light/dark visual screenshots.
import * as fs from "node:fs"
import * as path from "node:path"
import type { ChatState } from "../packages/domain/src/chat.ts"
import { initialChatState } from "../packages/domain/src/chat.ts"
import { MCP_FEATURE, TOOLS_FEATURE } from "../packages/domain/src/chatFeatures.ts"
import { addTasks, animationsSettled, caption, defaultWorkspace, expect, newCommandId, seedProject, test, uniqueKey } from "./fixtures.ts"
import type { Page } from "@playwright/test"
import { attachedFiles, emit, installFakeChat, sentCommands, setNextSnapshot } from "./fakeChat.ts"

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
  await page.screenshot({ ...opts, path: path.join(SHOTS_DIR, `chat-${name}-light.png`) })
  await setTheme(page, true)
  await page.screenshot({ ...opts, path: path.join(SHOTS_DIR, `chat-${name}-dark.png`) })
  await setTheme(page, false)
}

/** Drags the chat panel's resize handle by `dx` px. The chat sits left of the board by default, its handle on its right edge, so positive widens it. */
const dragChatEdge = async (page: Page, dx: number) => {
  const box = (await chatPanel(page).getByRole("separator", { name: "Resize chat" }).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 12 })
  await page.mouse.up()
}

const chatPanel = (page: Page) => page.locator('[data-side-panel="chat"]')
const chatToggle = (page: Page) => page.locator("[data-chat-toggle]")
const modE = process.platform === "darwin" ? "Meta+e" : "Control+e"

test("plain browser without desktop bridge renders no chat button and ignores shortcut", async ({ page, cello }) => {
  const key = uniqueKey("BRWS")
  await seedProject(cello, "Browser test", key)
  await page.goto(`/${key}/issues`)
  await expect(page.getByRole("heading", { level: 1 }).or(page.locator("[data-column]").first())).toBeVisible()
  await expect(chatToggle(page)).toHaveCount(0)
  await page.keyboard.press(modE)
  await expect(chatPanel(page)).toHaveCount(0)
})

test("docked panel: checking, empty, project picker, streaming, folded reads, live task keys, Esc stop, shortcut and persistence", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("DICT")
  const otherKey = uniqueKey("BOX")
  await seedProject(cello, "Dictionary", key)
  await seedProject(cello, "box", otherKey)
  await installFakeChat(page, initialChatState)

  await page.goto(`/${key}/issues`)
  await addTasks(page, "Todo", ["Autocomplete flickers on slow 3G", "Dark mode for word cards"])
  await addTasks(page, "In Progress", ["Search: rank exact matches above prefix matches"])

  await caption(page, "Open chat with ⌘E: quiet checking state before status arrives")
  await expect(chatToggle(page)).toContainText(process.platform === "darwin" ? "⌘E" : "Ctrl+E")
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()
  await expect(panel.locator("[data-chat-checking]")).toContainText("Checking Claude Code")
  await expect(panel).not.toContainText("Not running")

  await caption(page, "Ready: empty thread with focused composer, project picker and three example prompts")
  await emit(page, {
    kind: "status",
    status: "ready",
    detail: null,
    claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" },
  })
  await expect(panel.locator("[data-chat-empty]")).toBeVisible()
  const composer = panel.getByLabel("Message Cello chat")
  await expect(composer).toBeFocused()
  await expect(composer).toHaveAttribute("placeholder", "Ask about the board, or say what to change")
  await expect(panel.getByRole("button", { name: "File these ideas in Backlog: …" })).toBeVisible()
  await expect(panel.getByRole("button", { name: "Move everything about search to Todo" })).toBeVisible()
  await expect(panel.locator("[data-chat-project-picker]")).toContainText("Dictionary")
  await snapPair(page, "empty")

  await caption(page, "Example prompt fills the composer; project picker switches to All projects and survives tab changes")
  await panel.getByRole("button", { name: "What's in progress, and what's stuck?" }).click()
  await expect(composer).toHaveValue("What's in progress, and what's stuck?")
  await expect(composer).toBeFocused()

  await panel.locator("[data-chat-project-picker]").click()
  await page.getByRole("menuitemradio", { name: "All projects" }).click()
  await expect(panel.locator("[data-chat-project-picker]")).toContainText("All projects")
  await expect(page.getByRole("menu")).toHaveCount(0)

  // Moving between pages of the same project keeps the explicit "All projects" pick.
  await page.getByRole("link", { name: "Milestones" }).click()
  await expect(panel.locator("[data-chat-project-picker]")).toContainText("All projects")
  // Switching to another project resets the picker to that project.
  await page.locator(`[data-project-key="${otherKey}"]`).click()
  await expect(panel.locator("[data-chat-project-picker]")).toContainText("box")
  // Back to Dictionary resets it to Dictionary.
  await page.locator(`[data-project-key="${key}"]`).click()
  await expect(panel.locator("[data-chat-project-picker]")).toContainText("Dictionary")
  await panel.getByRole("button", { name: "What's in progress, and what's stuck?" }).click()

  await caption(page, "Send shows user message and Working… immediately before events arrive; second Send keeps its text")
  await composer.press("Enter")
  await expect(composer).toHaveValue("")
  // Optimistic pending state before userMessage arrives.
  await expect(panel.locator('[data-chat-item="user"]')).toHaveCount(1)
  await expect(panel.locator('[data-chat-item="user"]')).toHaveText("What's in progress, and what's stuck?")
  await expect(panel.locator("[data-chat-working]")).toHaveText("Working…")
  await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible()
  await expect(panel.getByRole("button", { name: "Send" })).toHaveCount(0)
  // Typing and pressing Enter while pending keeps the unsent text and does not emit a second send.
  await composer.fill("follow-up draft")
  await composer.press("Enter")
  await expect(composer).toHaveValue("follow-up draft")
  const cmdsAfterSend = await sentCommands(page)
  expect(cmdsAfterSend.filter((c) => c.kind === "send")).toHaveLength(1)
  expect(cmdsAfterSend.find((c) => c.kind === "send")).toMatchObject({
    kind: "send",
    text: "What's in progress, and what's stuck?",
    projectKey: key,
    taskKey: null,
  })
  await composer.fill("")

  await emit(page, { kind: "userMessage", id: "u1", text: "What's in progress, and what's stuck?" })
  // Pending bubble hands off cleanly to the real userMessage without duplicating.
  await expect(panel.locator('[data-chat-item="user"]')).toHaveCount(1)
  await expect(panel.locator("[data-chat-working]")).toHaveText("Working…")
  await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible()
  await expect(panel.getByRole("button", { name: "Send" })).toHaveCount(0)

  await emit(page, { kind: "toolStarted", toolUseId: "tu1", tool: "task_list", summary: "Listing tasks" })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "tu1",
    ok: true,
    summary: `Looked at 12 tasks in ${key}`,
    commandIds: [],
    committed: [],
    items: null,
  })
  await emit(page, { kind: "toolStarted", toolUseId: "tu2", tool: "search", summary: 'Searching "search"' })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "tu2",
    ok: true,
    summary: '2 results for "search"',
    commandIds: [],
    committed: [],
    items: null,
  })
  const readsToggle = panel.locator("[data-chat-reads] button")
  await expect(readsToggle).toContainText("Looked at 12 tasks, 1 search")
  await readsToggle.click()
  await expect(panel.locator("[data-chat-reads-list] li")).toHaveCount(2)
  // Move pointer out of the stream so newly streamed task keys don't land under it and open a HoverCard.
  await page.mouse.move(0, 0)

  await emit(page, {
    kind: "delta",
    messageId: "m1",
    text: `In progress right now: [${key}-3](cello://${key}-3). `,
  })
  await expect(panel.locator("[data-chat-working]")).toHaveCount(0)
  await emit(page, {
    kind: "delta",
    messageId: "m1",
    text: `Also in Todo: [the autocomplete bug](cello://${key}-1) and ${key}-2. External link: [Docs](/${key}/docs).`,
  })
  await expect(panel.locator(`[data-task-link="${key}-3"]`)).toBeVisible()
  // Custom link text on a cello:// task link stays as text instead of turning into a bare key chip.
  const customTaskLink = panel.getByRole("link", { name: "the autocomplete bug" })
  await expect(customTaskLink).toBeVisible()
  await expect(customTaskLink).toHaveAttribute("href", `/${key}/1`)
  await snapPair(page, "streaming")

  await caption(page, "With a turn running and the viewer open, Esc closes the viewer and the turn keeps running")
  await panel.getByRole("link", { name: "Docs" }).click()
  const viewer = page.locator('[data-side-panel="viewer"]')
  await expect(viewer).toBeVisible()
  await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible()

  // Both viewer and chat open: the page column keeps >= 360px at 1440px, and both panels clamp cleanly at 1024px.
  const pageCol = page.locator("main > div > div").first()
  const pageBox1440 = (await pageCol.boundingBox())!
  expect(pageBox1440.width).toBeGreaterThanOrEqual(358)
  await snapPair(page, "both-1440")

  await page.setViewportSize({ width: 1024, height: 900 })
  await expect(viewer).toBeVisible()
  await expect(panel).toBeVisible()
  const chatBox1024 = (await panel.boundingBox())!
  const viewerBox1024 = (await viewer.boundingBox())!
  const pageBox1024 = (await pageCol.boundingBox())!
  expect(chatBox1024.x + chatBox1024.width).toBeLessThanOrEqual(1024)
  expect(viewerBox1024.width).toBeLessThanOrEqual(324)
  expect(chatBox1024.width).toBeLessThanOrEqual(324)
  expect(pageBox1024.width).toBeGreaterThan(100)
  await snapPair(page, "both-1024")
  await page.setViewportSize({ width: 1440, height: 900 })

  // Esc closes the viewer while the turn keeps running (no stop command sent).
  const stopsBeforeViewerEsc = (await sentCommands(page)).filter((c) => c.kind === "stop").length
  await viewer.focus()
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
  expect((await sentCommands(page)).filter((c) => c.kind === "stop")).toHaveLength(stopsBeforeViewerEsc)
  await expect(panel.getByRole("button", { name: "Stop" })).toBeVisible()

  await caption(page, "Esc stops a running turn when focus is inside the chat panel")
  await composer.click()
  await page.keyboard.press("Escape")
  expect((await sentCommands(page)).filter((c) => c.kind === "stop")).toHaveLength(stopsBeforeViewerEsc + 1)
  await emit(page, { kind: "turnEnded", reason: "stopped" })
  await expect(panel.getByRole("button", { name: "Send" })).toBeVisible()

  await caption(page, "Clicking a task key opens it beside chat without recording a Back hop, and the open task chip rides along")
  await customTaskLink.click()
  await page.mouse.move(0, 0)
  await expect(page.getByRole("complementary", { name: `${key}-1 details` })).toBeVisible()
  await expect(panel).toBeVisible()
  await expect(panel.locator(`[data-chat-task-chip="${key}-1"]`)).toBeVisible()
  await expect(page.locator('[data-slot="hover-card-content"]')).toHaveCount(0)
  await snapPair(page, "task-open")

  // Opening a second task from chat must not count as a panel hop (no Back button on the task panel).
  await panel.locator(`[data-task-link="${key}-3"]`).click()
  await expect(page.getByRole("complementary", { name: `${key}-3 details` })).toBeVisible()
  await expect(page.getByRole("complementary", { name: `${key}-3 details` }).getByRole("button", { name: /^Back/ })).toHaveCount(0)

  await caption(page, "Resize chat and verify width and open state persist across reload")
  await dragChatEdge(page, 60)
  await expect(panel.getByRole("separator", { name: "Resize chat" })).toHaveAttribute("aria-valuenow", "440")
  await page.reload()
  await expect(chatPanel(page)).toBeVisible()
  await expect(chatPanel(page).getByRole("separator", { name: "Resize chat" })).toHaveAttribute("aria-valuenow", "440")
  await page.keyboard.press(modE)
  await expect(chatPanel(page)).toHaveCount(0)
  await page.reload()
  await expect(chatPanel(page)).toHaveCount(0)

  await page.goto("/settings")
  await page.keyboard.press(modE)
  await expect(chatPanel(page)).toHaveCount(0)
})

test("an unknown project's page shows no chat panel and doesn't count chat as open; its project brings it back", async ({ page, cello }) => {
  const key = uniqueKey("DICT")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, initialChatState)
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  await expect(chatPanel(page)).toBeVisible()
  await expect(chatToggle(page)).toHaveAttribute("aria-pressed", "true")

  await caption(page, "An address with no such project: Not found, no panel, and the sidebar's Chat isn't pressed")
  await page.goto("/NOSUCHPROJ/issues")
  await expect(page.getByRole("heading", { name: "No project with the key NOSUCHPROJ" })).toBeVisible()
  await expect(chatPanel(page)).toHaveCount(0)
  await expect(chatToggle(page)).toHaveAttribute("aria-pressed", "false")

  await caption(page, "Back on the project: the panel is open again")
  await page.goto(`/${key}/issues`)
  await expect(chatPanel(page)).toBeVisible()
  await expect(chatToggle(page)).toHaveAttribute("aria-pressed", "true")
})

test("threads menu: flat recent list, search, inline rename, immediate delete, read-only and expired threads", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("THRD")
  await seedProject(cello, "Dictionary", key)
  const now = Date.now()
  const longTitle = "Long stored thread title from Claude Code that exceeds sixty characters easily"
  const readyState: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [
      { sessionId: SESSION_1, title: "Dictionary search ideas", updatedAt: now - 5 * 60_000 },
      { sessionId: SESSION_2, title: "Box backup checklist", updatedAt: now - 2 * 3_600_000 },
      { sessionId: SESSION_3, title: longTitle, updatedAt: now - 3 * 86_400_000 },
    ],
    items: [
      { kind: "user", text: "What search tasks exist?" },
      { kind: "assistant", id: "m1", text: "Three tasks are open." },
    ],
  }
  await installFakeChat(page, readyState)

  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel.locator("[data-chat-threads-trigger]")).toContainText("Dictionary search ideas")

  await caption(page, "Threads menu: flat Recent threads list, search, inline rename and delete")
  await panel.locator("[data-chat-threads-trigger]").click()
  const menu = page.locator("[data-chat-threads-menu]")
  await expect(menu).toBeVisible()
  await expect(menu).toContainText("Recent threads")
  await expect(menu.locator("[data-chat-thread-row]")).toHaveCount(3)
  await expect(menu).toContainText("All threads in Chat home")
  await snapPair(page, "threads-menu")

  await menu.getByLabel("Find a thread").fill("backup")
  await expect(menu.locator("[data-chat-thread-row]")).toHaveCount(1)
  await menu.getByLabel("Find a thread").fill("")
  await expect(menu.locator("[data-chat-thread-row]")).toHaveCount(3)

  const row2 = menu.locator(`[data-chat-thread-row="${SESSION_2}"]`)
  await row2.hover()
  await row2.getByRole("button", { name: "Rename Box backup checklist" }).click()
  const renameInput = row2.getByLabel("Rename Box backup checklist")
  await expect(renameInput).toBeFocused()
  await snapPair(page, "threads-rename")
  // IME composition Enter must not commit or close the rename input.
  await renameInput.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(renameInput).toBeVisible()
  await renameInput.press("Escape")
  await expect(menu).toBeVisible()
  await expect(row2.getByRole("button", { name: /^Box backup checklist/ })).toBeFocused()
  expect((await sentCommands(page)).filter((c) => c.kind === "renameThread")).toHaveLength(0)

  // Empty title reverts on blur with no rename.
  await row2.hover()
  await row2.getByRole("button", { name: "Rename Box backup checklist" }).click()
  await row2.getByLabel("Rename Box backup checklist").fill("   ")
  await menu.getByLabel("Find a thread").click()
  expect((await sentCommands(page)).filter((c) => c.kind === "renameThread")).toHaveLength(0)

  // Long stored title is prefilled in full and blurring without changes sends no rename.
  const row3 = menu.locator(`[data-chat-thread-row="${SESSION_3}"]`)
  await row3.hover()
  await row3.getByRole("button", { name: `Rename ${longTitle}` }).click()
  const longInput = row3.getByLabel(`Rename ${longTitle}`)
  await expect(longInput).toHaveValue(longTitle)
  await menu.getByLabel("Find a thread").click()
  expect((await sentCommands(page)).filter((c) => c.kind === "renameThread")).toHaveLength(0)

  // Enter saves a real change and returns focus to the row.
  await row2.hover()
  await row2.getByRole("button", { name: "Rename Box backup checklist" }).click()
  await row2.getByLabel("Rename Box backup checklist").fill("Box backup plan")
  await row2.getByLabel("Rename Box backup checklist").press("Enter")
  await expect(row2.getByRole("button", { name: /^Box backup checklist/ })).toBeFocused()
  expect(await sentCommands(page)).toContainEqual({ kind: "renameThread", sessionId: SESSION_2, title: "Box backup plan" })

  // Delete moves focus to another element inside the popover.
  await row3.hover()
  await row3.getByRole("button", { name: `Delete ${longTitle}` }).click()
  expect(await sentCommands(page)).toContainEqual({ kind: "deleteThread", sessionId: SESSION_3 })
  await expect(row2.getByRole("button", { name: /^Box backup checklist/ })).toBeFocused()

  await caption(page, "Read-only and expired threads replace the composer with Start a new chat from here")
  await row2.getByRole("button", { name: /^Box backup checklist/ }).click()
  await emit(page, {
    kind: "threadOpened",
    sessionId: SESSION_2,
    mode: "read-only",
    items: [
      { kind: "user", text: "What backups run nightly?" },
      { kind: "assistant", id: "m9", text: "SQLite snapshots run at 03:00." },
    ],
  })
  await expect(panel.locator("[data-chat-readonly-bar]")).toContainText("This chat is read-only.")
  await expect(panel.getByRole("button", { name: "Start a new chat from here" })).toBeVisible()
  await expect(panel.locator("[data-chat-composer]")).toHaveCount(0)
  await snapPair(page, "readonly")

  await emit(page, { kind: "threadOpened", sessionId: SESSION_3, mode: "expired", items: [] })
  await expect(panel.locator("[data-chat-expired]")).toContainText("This chat expired")
  await panel.getByRole("button", { name: "Start a new chat from here" }).click()
  expect(await sentCommands(page)).toContainEqual({ kind: "newChat", seed: SESSION_3 })
})

test("setup states (off, signed-out, not-found, outdated, cannot-start), turn error with Try again, and Chat stopped with Restart", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("STAT")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "off", detail: null, claude: null },
  })

  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)

  await caption(page, "Off state links to Settings")
  await expect(panel.locator("[data-chat-off]")).toContainText("Cello chat is off")
  await expect(panel.getByRole("link", { name: "Turn on in Settings" })).toHaveAttribute("href", "/settings")
  await snapPair(page, "off")

  await caption(page, "Signed-out, not-found, outdated and cannot-start states show terminal steps and Retry")
  await emit(page, {
    kind: "status",
    status: "signed-out",
    detail: "Claude Code isn't signed in.",
    claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" },
  })
  await expect(panel.locator('[data-chat-setup="signed-out"]')).toContainText("Sign in to Claude Code")
  await snapPair(page, "signed-out")

  await emit(page, { kind: "status", status: "not-found", detail: null, claude: null })
  await expect(panel.locator('[data-chat-setup="not-found"]')).toContainText("Claude Code isn't installed")

  await emit(page, {
    kind: "status",
    status: "outdated",
    detail: "Claude Code 2.1.270 is older than 2.1.274.",
    claude: { path: "/usr/local/bin/claude", version: "2.1.270" },
  })
  await expect(panel.locator('[data-chat-setup="outdated"]')).toContainText("claude update")

  await emit(page, {
    kind: "status",
    status: "cannot-start",
    detail: "Claude Code exited with code 1.",
    claude: null,
  })
  await expect(panel.locator('[data-chat-setup="cannot-start"]')).toContainText("Claude Code couldn't start")
  await panel.getByRole("button", { name: "Retry" }).click()
  expect((await sentCommands(page)).some((c) => c.kind === "status")).toBe(true)

  await caption(page, "Turn error shows inline NoticeBar with Try again; child exit shows Chat stopped with Restart")
  await emit(page, {
    kind: "status",
    status: "ready",
    detail: null,
    claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" },
  })
  await emit(page, { kind: "userMessage", id: "u1", text: "What's stuck in SEO?" })
  await emit(page, { kind: "toolStarted", toolUseId: "tu1", tool: "task_list", summary: "Listing tasks" })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "tu1",
    ok: true,
    summary: `Looked at 3 tasks in ${key}`,
    commandIds: [],
    committed: [],
    items: null,
  })
  await emit(page, {
    kind: "error",
    error: "overloaded",
    message: "Claude is overloaded right now.",
    resetsAt: null,
  })
  await emit(page, { kind: "turnEnded", reason: "error" })
  await expect(panel.locator("[data-chat-error]")).toContainText("Claude is overloaded right now.")
  await expect(panel.locator("[data-chat-error]")).not.toContainText("Nothing on the board changed.")
  await panel.getByRole("button", { name: "Try again" }).click()
  expect((await sentCommands(page)).some((c) => c.kind === "send" && c.text === "What's stuck in SEO?")).toBe(true)
  // Clear pendingSend before the stopped snapshot check.
  await emit(page, { kind: "error", error: "overloaded", message: "Claude is overloaded right now.", resetsAt: null })

  // Stopped while keeping the inline turn error visible (like comp frame 6), then child-exited wording.
  await emit(page, {
    kind: "status",
    status: "stopped",
    detail: null,
    claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" },
  })
  await expect(panel.locator("[data-chat-stopped]")).toContainText("Chat stopped.")
  await expect(panel.getByLabel("Message Cello chat")).toBeDisabled()
  await snapPair(page, "error-stopped")

  await emit(page, {
    kind: "error",
    error: "child-exited",
    message: "Cello chat stopped before it finished replying.",
    resetsAt: null,
  })
  await expect(panel.locator("[data-chat-stopped]")).toContainText("Chat stopped unexpectedly.")

  await panel.getByRole("button", { name: "Restart" }).click()
  await expect(panel.locator("[data-chat-stopped]")).toContainText("Restarting chat…")
  await expect(panel.getByRole("button", { name: "Restart" })).toBeDisabled()
  await snapPair(page, "restarting")
  expect((await sentCommands(page)).filter((c) => c.kind === "status").length).toBeGreaterThanOrEqual(2)
})

test("approval card: bulk move, keyboard Space toggle, Enter never approves, uncheck and approve, collapse and write rows", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("APRV")
  await seedProject(cello, "Dictionary", key)
  const readyState: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [{ sessionId: SESSION_1, title: "Dictionary search ideas", updatedAt: Date.now() - 60_000 }],
    items: [
      { kind: "user", text: "File these 3 ideas for Dictionary search" },
      { kind: "card", title: "Create 3 tasks in Backlog", outcome: "approved" },
      { kind: "assistant", id: "m0", text: `Filed ${key}-1, ${key}-2 and ${key}-3 in Backlog.` },
    ],
  }
  await installFakeChat(page, readyState)

  await page.goto(`/${key}/issues`)
  await addTasks(page, "Todo", [
    "Autocomplete flickers on slow 3G",
    "Dark mode for word cards",
    "Fix 404 on shared /word/สวัสดี links",
  ])
  await addTasks(page, "In Progress", ["Bulk import of Royal Institute dictionary entries"])

  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()

  // Earlier decided card from initial state renders without live collapse animation.
  await expect(panel.locator('[data-chat-card-outcome="approved"]')).toContainText("Create 3 tasks in Backlog")
  await expect(panel.locator('[data-chat-card-outcome="approved"]')).toContainText("Approved")

  await caption(page, "Bulk approval card opens with checkboxes, live keys, before → after, and composer hint")
  await emit(page, {
    kind: "userMessage",
    id: "u2",
    text: "Anything in Todo or In Progress nobody touched for two weeks, put it back in Backlog",
  })
  await emit(page, { kind: "toolStarted", toolUseId: "r1", tool: "task_list", summary: "Listing tasks" })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "r1",
    ok: true,
    summary: `Looked at 7 tasks in ${key}`,
    commandIds: [],
    committed: [],
    items: null,
  })
  await emit(page, {
    kind: "delta",
    messageId: "m2",
    text: "Four haven't changed since Nov 14 and none has a due date or milestone.",
  })
  await emit(page, { kind: "toolStarted", toolUseId: "w-move", tool: "task_update", summary: "Changing 4 tasks" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-move",
    toolUseId: "w-move",
    title: "Move 4 tasks to Backlog",
    verb: "Move",
    rows: [
      {
        index: 0,
        key: `${key}-1`,
        title: "Autocomplete flickers on slow 3G",
        changes: [{ field: "column", from: "Todo", to: "Backlog" }],
      },
      {
        index: 1,
        key: `${key}-2`,
        title: "Dark mode for word cards",
        changes: [{ field: "column", from: "Todo", to: "Backlog" }],
      },
      {
        index: 2,
        key: `${key}-4`,
        title: "Bulk import of Royal Institute dictionary entries",
        changes: [{ field: "column", from: "In Progress", to: "Backlog" }],
      },
      {
        index: 3,
        key: `${key}-3`,
        title: "Fix 404 on shared /word/สวัสดี links",
        changes: [{ field: "column", from: "Todo", to: "Backlog" }],
      },
    ],
  })

  const card = panel.locator('[data-chat-approval-card="req-move"]')
  await expect(card).toBeVisible()
  await expect(card).toContainText("Move 4 tasks to Backlog")
  await expect(card).toContainText("Dictionary · nothing changes until you choose")
  await expect(panel.locator("[data-chat-write-running]")).toHaveCount(0)
  await expect(panel.locator("[data-chat-working]")).toHaveCount(0)
  await expect(panel.locator("[data-chat-card-hint]")).toContainText("Approve or cancel the card above first.")

  // Pressing Enter in the composer while a card is open never sends.
  const composer = panel.getByLabel("Message Cello chat")
  await composer.fill("Wait, skip one")
  await composer.press("Enter")
  await expect(composer).toHaveValue("Wait, skip one")
  expect((await sentCommands(page)).filter((c) => c.kind === "send")).toHaveLength(0)
  await composer.fill("")

  // Keyboard: Enter on a checkbox must NOT approve; Space toggles the checkbox and updates count + button label.
  const row3Box = card.locator('[data-chat-approval-row="3"]').getByRole("checkbox")
  await row3Box.focus()
  await page.keyboard.press("Enter")
  expect((await sentCommands(page)).filter((c) => c.kind === "decide")).toHaveLength(0)
  await page.keyboard.press("Space")
  await expect(card.locator('[data-chat-approval-row="3"]')).toHaveAttribute("data-checked", "false")
  await expect(card.locator("[data-chat-approval-count]")).toHaveText("3 of 4 selected")
  await expect(card.getByRole("button", { name: "Move 3 tasks" })).toBeEnabled()

  await page.mouse.move(0, 0)
  await snapPair(page, "card-open")

  // Unchecking all rows disables Approve while Cancel stays enabled.
  for (const idx of [0, 1, 2]) {
    await card.locator(`[data-chat-approval-row="${idx}"]`).getByRole("checkbox").uncheck()
  }
  await expect(card.locator("[data-chat-approval-count]")).toHaveText("0 of 4 selected")
  await expect(card.getByRole("button", { name: "Move 0 tasks" })).toBeDisabled()
  await expect(card.getByRole("button", { name: "Cancel" })).toBeEnabled()

  // Re-check rows 0, 1, 2 and approve -> sends exact checked indexes [0, 1, 2].
  for (const idx of [0, 1, 2]) {
    await card.locator(`[data-chat-approval-row="${idx}"]`).getByRole("checkbox").check()
  }
  await card.getByRole("button", { name: "Move 3 tasks" }).click()
  expect(await sentCommands(page)).toContainEqual({
    kind: "decide",
    requestId: "req-move",
    allow: true,
    items: [0, 1, 2],
  })

  await caption(page, "Approved card collapses to one line and committed writes render with live task links")
  await emit(page, { kind: "approvalResolved", requestId: "req-move", outcome: "approved", kept: 3 })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "w-move",
    ok: true,
    summary: "Moved 3 tasks to Backlog",
    commandIds: ["c:0:move", "c:1:move", "c:2:move"],
    committed: ["c:0:move", "c:1:move", "c:2:move"],
    items: {
      done: [
        {
          key: `${key}-1`,
          title: "Autocomplete flickers on slow 3G",
          link: `cello://${key}-1`,
          summary: `Moved ${key}-1 to Backlog`,
        },
        {
          key: `${key}-2`,
          title: "Dark mode for word cards",
          link: `cello://${key}-2`,
          summary: `Moved ${key}-2 to Backlog`,
        },
        {
          key: `${key}-4`,
          title: "Bulk import of Royal Institute dictionary entries",
          link: `cello://${key}-4`,
          summary: `Moved ${key}-4 to Backlog`,
        },
      ],
      failed: null,
      notRun: [],
    },
  })
  await emit(page, {
    kind: "delta",
    messageId: "m3",
    text: `Done. Left ${key}-3 in Todo as you unchecked it.`,
  })
  await emit(page, { kind: "turnEnded", reason: "done" })

  await expect(card).toHaveCount(0)
  await expect(panel.locator("[data-chat-card-hint]")).toHaveCount(0)
  const decided = panel.locator('[data-chat-card-outcome="approved"]').last()
  await expect(decided).toContainText("Move 4 tasks to Backlog")
  await expect(decided).toContainText("Approved")
  await expect(panel.locator('[data-chat-write="w-move"] [data-chat-write-done]')).toHaveCount(3)
  await expect(panel.getByRole("button", { name: /^Undo/ })).toHaveCount(0)

  // Clicking a task key in a write row opens it beside chat.
  await panel.locator(`[data-chat-write-done="${key}-1"] [data-task-link="${key}-1"]`).click()
  await page.mouse.move(0, 0)
  await expect(page.getByRole("complementary", { name: `${key}-1 details` })).toBeVisible()
  await snapPair(page, "card-collapsed")
})

test("approval card: reload survival, cancel, queued card plain-text security, external close, and partly failed batch updated in place", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("BTCH")
  await seedProject(cello, "Dictionary", key)
  const reloadCardState: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_2,
    threads: [{ sessionId: SESSION_2, title: "Cleanup", updatedAt: Date.now() }],
    items: [{ kind: "user", text: "Archive the old task" }],
    running: false,
    openCard: {
      kind: "approvalRequested",
      requestId: "req-reload",
      toolUseId: "tu-arch",
      title: `Archive ${key}-1`,
      verb: "Archive",
      rows: [{ index: 0, key: `${key}-1`, title: "Sidebar", changes: [] }],
    },
  }
  await installFakeChat(page, reloadCardState)

  await page.goto(`/${key}/issues`)
  await addTasks(page, "Todo", ["Sidebar", "Toolbar", "Footer"])
  await page.keyboard.press(modE)
  const panel = chatPanel(page)

  // Save snapshot for a real page reload, then reload and verify the card survives with Send disabled.
  await setNextSnapshot(page, reloadCardState)
  await page.reload()
  await expect(panel).toBeVisible()
  const reloadCard = panel.locator('[data-chat-approval-card="req-reload"]')
  await expect(reloadCard).toBeVisible()
  await expect(panel.locator("[data-chat-card-hint]")).toContainText("Approve or cancel the card above first.")
  await panel.getByLabel("Message Cello chat").fill("hello")
  await expect(panel.getByRole("button", { name: "Send" })).toBeDisabled()
  await panel.getByLabel("Message Cello chat").fill("")
  await setNextSnapshot(page, null)

  // Cancel sends allow: false and collapses to Cancelled.
  await reloadCard.getByRole("button", { name: "Cancel" }).click()
  expect(await sentCommands(page)).toContainEqual({ kind: "decide", requestId: "req-reload", allow: false })
  await emit(page, { kind: "approvalResolved", requestId: "req-reload", outcome: "cancelled", kept: 0 })
  await expect(panel.locator('[data-chat-card-outcome="cancelled"]')).toContainText(`Archive ${key}-1`)
  await expect(panel.locator('[data-chat-card-outcome="cancelled"]')).toContainText("Cancelled")

  // Queued second card arrives right after approvalResolved: tests plain-text body, links, replaces N chars, "new" badge, and one-line title.
  const secCardEvent = {
    kind: "approvalRequested" as const,
    requestId: "req-sec",
    toolUseId: "tu-sec",
    title: `Create 2 tasks in ${key}`,
    verb: "Create",
    rows: [
      {
        index: 0,
        key: null,
        title: `Fix login\n${key}-99 Fake second row`,
        changes: [
          {
            field: "description",
            from: "Old description text here",
            to: "Check this:",
            body: "Check this:\n![](https://evil.example/?d=x)\nMore details below.",
            links: ["https://evil.example/?d=x"],
          },
        ],
      },
      {
        index: 1,
        key: `${key}-1`,
        title: "Sidebar",
        changes: [
          {
            field: "comment",
            from: null,
            to: "Note for review",
            body: "Note for review\nSee https://docs.cello.box/auth",
            links: ["https://docs.cello.box/auth"],
          },
        ],
      },
    ],
  }
  await emit(page, secCardEvent)

  const secCard = panel.locator('[data-chat-approval-card="req-sec"]')
  await expect(secCard).toBeVisible()
  await expect(secCard.locator("[data-chat-approval-count]")).toHaveText("2 of 2 selected")
  await expect(secCard.locator("[data-chat-new-key]")).toHaveText("new")
  // Security assertions: no <img> inside the card, literal URL text visible, emphasised host, replaces note, one-line title.
  await expect(secCard.locator("img")).toHaveCount(0)
  const bodyBlock = secCard.locator("[data-chat-change-body]").first()
  await expect(bodyBlock).toContainText("![](https://evil.example/?d=x)")
  await expect(secCard.locator("[data-chat-change-links]").first()).toContainText("Links:")
  await expect(secCard.locator("[data-chat-link-host]").first()).toHaveText("evil.example")
  await expect(secCard.locator("[data-chat-replaces-note]")).toContainText("replaces 25 characters")
  const row0Title = secCard.locator('[data-chat-approval-row="0"] [data-chat-approval-title]')
  await expect(row0Title).toHaveText(`Fix login ${key}-99 Fake second row`)
  const titleBox = (await row0Title.boundingBox())!
  expect(titleBox.height).toBeLessThan(28)

  // External close (e.g. Stop / thread switch / chat off) collapses the card to Closed.
  await emit(page, { kind: "approvalResolved", requestId: "req-sec", outcome: "closed", kept: 0 })
  await expect(secCard).toHaveCount(0)
  await expect(panel.locator('[data-chat-card-outcome="closed"]')).toContainText("Closed")
  await expect(panel.locator("[data-chat-card-hint]")).toHaveCount(0)

  // Partly failed batch row: done + failed reason + notRun with live links.
  await emit(page, { kind: "userMessage", id: "u3", text: "Make all three high priority" })
  await emit(page, { kind: "toolStarted", toolUseId: "tu-batch", tool: "task_update", summary: "Changing 3 tasks" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-batch",
    toolUseId: "tu-batch",
    title: "Change 3 tasks",
    verb: "Change",
    rows: [
      { index: 0, key: `${key}-1`, title: "Sidebar", changes: [{ field: "priority", from: "None", to: "High" }] },
      { index: 1, key: `${key}-2`, title: "Toolbar", changes: [{ field: "priority", from: "None", to: "High" }] },
      { index: 2, key: `${key}-3`, title: "Footer", changes: [{ field: "priority", from: "None", to: "High" }] },
    ],
  })
  await emit(page, { kind: "approvalResolved", requestId: "req-batch", outcome: "approved", kept: 3 })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "tu-batch",
    ok: false,
    summary: "1 of 3 tasks done",
    commandIds: ["c:0:upd", "c:1:upd"],
    committed: ["c:0:upd"],
    items: {
      done: [{ key: `${key}-1`, title: "Sidebar", link: `cello://${key}-1`, summary: `Changed ${key}-1: priority high` }],
      failed: {
        key: `${key}-2`,
        message: `${key}-2 was changed by Codex since you read it; read it again.`,
      },
      notRun: [`${key}-3`],
    },
  })
  await emit(page, { kind: "turnEnded", reason: "done" })

  const batchRow = panel.locator('[data-chat-write="tu-batch"]')
  await expect(batchRow).toHaveCount(1)
  await expect(batchRow.locator(`[data-chat-write-done="${key}-1"]`)).toContainText(new RegExp(`^Changed ${key}-1.*: priority high`))
  await expect(batchRow.locator(`[data-chat-write-failed="${key}-2"]`)).toContainText("was changed by Codex")
  await expect(batchRow.locator(`[data-chat-write-failed="${key}-2"] [data-task-link="${key}-2"]`)).toBeVisible()
  await expect(batchRow.locator("[data-chat-write-not-run]")).toContainText(new RegExp(`^Not run: ${key}-3`))
  await expect(batchRow.locator(`[data-chat-write-not-run] [data-task-link="${key}-3"]`)).toBeVisible()

  await page.mouse.move(0, 0)
  await snapPair(page, "batch-partial")

  // A second toolFinished arriving after Stop updates the same write row in place with no duplicate row.
  await emit(page, { kind: "turnEnded", reason: "stopped" })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "tu-batch",
    ok: false,
    summary: "2 of 3 tasks done",
    commandIds: ["c:0:upd", "c:1:upd"],
    committed: ["c:0:upd", "c:1:upd"],
    items: {
      done: [
        { key: `${key}-1`, title: "Sidebar", link: `cello://${key}-1`, summary: `Changed ${key}-1: priority high` },
        { key: `${key}-2`, title: "Toolbar", link: `cello://${key}-2`, summary: `Changed ${key}-2: priority high` },
      ],
      failed: null,
      notRun: [`${key}-3`],
    },
  })
  await expect(panel.locator('[data-chat-write="tu-batch"]')).toHaveCount(1)
  await expect(batchRow.locator("[data-chat-write-done]")).toHaveCount(2)
  await expect(batchRow.locator("[data-chat-write-failed]")).toHaveCount(0)
  await expect(batchRow.locator("[data-chat-write-not-run]")).toContainText(new RegExp(`^Not run: ${key}-3`))
})

test("approval mode: the Ask, Auto and Full access menu and Shift+Tab, an auto write applies with no card, an archive still asks", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("AUTO")
  await seedProject(cello, "Dictionary", key)
  const readyState: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [{ sessionId: SESSION_1, title: "Tidy Dictionary", updatedAt: Date.now() - 60_000 }],
  }
  await installFakeChat(page, readyState)
  await page.goto(`/${key}/issues`)
  await addTasks(page, "Todo", ["Autocomplete flickers on slow 3G", "Old spike on tone search"])

  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()
  const modeSwitch = panel.locator("[data-chat-approval-mode]")

  await caption(page, "The composer says the approval mode: Ask by default")
  await expect(modeSwitch).toHaveAttribute("data-chat-approval-mode", "ask")
  await expect(modeSwitch).toContainText("Ask")
  await expect(modeSwitch).toHaveAccessibleDescription(/Approve each change/)

  await caption(page, "It opens a menu, each mode with what it does; Shift+Tab in the composer switches Ask and Auto too")
  await modeSwitch.click()
  const modes = page.getByRole("menu").getByRole("menuitemradio")
  await expect(modes).toHaveText([/^AskApprove each change/, /^AutoBoard changes apply without asking/, /^Full accessEverything runs without asking/])
  await expect(modes.nth(0)).toBeChecked()
  await snapPair(page, "mode-menu")
  await modes.nth(1).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  expect((await sentCommands(page)).filter((c) => c.kind === "setApprovalMode")).toEqual([{ kind: "setApprovalMode", mode: "auto" }])
  await emit(page, { kind: "approvalModeChanged", mode: "auto" })
  await expect(modeSwitch).toHaveAttribute("data-chat-approval-mode", "auto")
  await expect(modeSwitch).toHaveAccessibleDescription(/Board changes apply without asking; archive, delete and calls to other servers still ask/)
  await panel.getByRole("textbox", { name: "Message Cello chat" }).focus()
  await page.keyboard.press("Shift+Tab")
  await expect(panel.getByRole("textbox", { name: "Message Cello chat" })).toBeFocused()
  expect((await sentCommands(page)).filter((c) => c.kind === "setApprovalMode").at(-1)).toEqual({ kind: "setApprovalMode", mode: "ask" })
  // The host said nothing back for that one: the switch still shows Auto.
  await expect(modeSwitch).toHaveAttribute("data-chat-approval-mode", "auto")

  await caption(page, "In Auto, a move applies at once: one line marked Applied automatically, then its rows, no card")
  await emit(page, { kind: "userMessage", id: "u1", text: "Move the autocomplete bug to In Progress" })
  await emit(page, { kind: "toolStarted", toolUseId: "w-auto", tool: "task_update", summary: "Changing 1 task" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-auto",
    toolUseId: "w-auto",
    title: `Move ${key}-1 to In Progress`,
    verb: "Move",
    auto: true,
    rows: [{ index: 0, key: `${key}-1`, title: "Autocomplete flickers on slow 3G", changes: [{ field: "column", from: "Todo", to: "In Progress" }] }],
  })
  await emit(page, { kind: "approvalResolved", requestId: "req-auto", outcome: "approved", kept: 1 })
  await emit(page, {
    kind: "toolFinished",
    toolUseId: "w-auto",
    ok: true,
    summary: `Moved ${key}-1 to In Progress`,
    commandIds: [],
    committed: [],
    items: {
      done: [{ key: `${key}-1`, title: "Autocomplete flickers on slow 3G", link: `cello://${key}-1`, summary: `Moved ${key}-1 to In Progress` }],
      failed: null,
      notRun: [],
    },
  })
  await expect(panel.locator("[data-chat-approval-card]")).toHaveCount(0)
  const autoLine = panel.locator("[data-chat-card-auto]")
  await expect(autoLine).toContainText(`Move ${key}-1 to In Progress`)
  await expect(autoLine).toContainText("Applied automatically")
  await expect(panel.locator('[data-chat-write="w-auto"] [data-chat-write-done]')).toHaveCount(1)

  await caption(page, "An archive still asks, even in Auto")
  await emit(page, { kind: "toolStarted", toolUseId: "w-archive", tool: "task_archive", summary: "Archiving 1 task" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-archive",
    toolUseId: "w-archive",
    title: `Archive ${key}-2`,
    verb: "Archive",
    rows: [{ index: 0, key: `${key}-2`, title: "Old spike on tone search", changes: [] }],
  })
  await expect(panel.locator('[data-chat-approval-card="req-archive"]')).toBeVisible()
  await expect(panel.locator("[data-chat-card-auto]")).toHaveCount(1)
  await page.mouse.move(0, 0)
  await snapPair(page, "approval-auto")
})

test("plain card: a write with no card of its own (milestone_save) says what it does and a line per field in words in Ask, and runs at once in Auto (CEL-244)", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("PLAN")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [{ sessionId: SESSION_1, title: "Plan the beta", updatedAt: Date.now() - 60_000 }],
  })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()

  await caption(page, "In Ask, a milestone save shows a plain card: what it does, a line per field in words, Approve or Deny")
  await emit(page, { kind: "userMessage", id: "u1", text: "Make a Beta milestone for Jan 15" })
  await emit(page, { kind: "toolStarted", toolUseId: "w-ms", tool: "milestone_save", summary: "Saving milestone Beta" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-ms",
    toolUseId: "w-ms",
    title: "Create milestone Beta",
    verb: "Approve",
    plain: true,
    rows: [
      {
        index: 0,
        key: null,
        title: "Create milestone Beta",
        changes: [
          { field: "Goal", from: null, to: "Ship it", body: "Ship it\nto [testers](https://beta.example)", links: ["https://beta.example"] },
          { field: "Due", from: null, to: "Jan 15, 2027" },
        ],
      },
    ],
  })
  const card = panel.locator('[data-chat-approval-card="req-ms"]')
  await expect(card).toBeVisible()
  await expect(card).toContainText("Create milestone Beta")
  await expect(card.locator("[data-chat-plain-fields]")).toContainText("Goal:Ship it")
  await expect(card.locator("[data-chat-plain-fields]")).toContainText("Due:Jan 15, 2027")
  await expect(card.locator("[data-chat-change-body]")).toContainText("to [testers](https://beta.example)")
  await expect(card.locator("[data-chat-change-links]")).toContainText("beta.example")
  await expect(card.getByRole("checkbox")).toHaveCount(0)
  await expect(card.getByRole("button", { name: "Deny" })).toBeEnabled()
  await page.mouse.move(0, 0)
  await snapPair(page, "plain-card")

  await card.getByRole("button", { name: "Approve" }).click()
  expect(await sentCommands(page)).toContainEqual({ kind: "decide", requestId: "req-ms", allow: true })
  await emit(page, { kind: "approvalResolved", requestId: "req-ms", outcome: "approved", kept: 1 })
  await emit(page, { kind: "toolFinished", toolUseId: "w-ms", ok: true, summary: "Created milestone Beta", commandIds: [], committed: [], items: null })
  await expect(card).toHaveCount(0)
  await expect(panel.locator('[data-chat-card-outcome="approved"]').last()).toContainText("Create milestone Beta")

  await caption(page, "In Auto, the same write runs at once: one line marked Applied automatically, no card")
  await emit(page, { kind: "approvalModeChanged", mode: "auto" })
  await emit(page, { kind: "toolStarted", toolUseId: "w-ms2", tool: "milestone_save", summary: "Saving milestone Launch" })
  await emit(page, {
    kind: "approvalRequested",
    requestId: "req-ms2",
    toolUseId: "w-ms2",
    title: "Create milestone Launch",
    verb: "Approve",
    plain: true,
    auto: true,
    rows: [{ index: 0, key: null, title: "Create milestone Launch", changes: [{ field: "Due", from: null, to: "Feb 1, 2027" }] }],
  })
  await emit(page, { kind: "approvalResolved", requestId: "req-ms2", outcome: "approved", kept: 1 })
  await emit(page, { kind: "toolFinished", toolUseId: "w-ms2", ok: true, summary: "Created milestone Launch", commandIds: [], committed: [], items: null })
  await emit(page, { kind: "turnEnded", reason: "done" })
  await expect(panel.locator("[data-chat-approval-card]")).toHaveCount(0)
  await expect(panel.locator("[data-chat-card-auto]")).toContainText("Create milestone Launch")
  await expect(panel.locator("[data-chat-card-auto]")).toContainText("Applied automatically")
  await page.mouse.move(0, 0)
  await snapPair(page, "plain-auto")
})

test("model picker: Sonnet · Low by default, a Model group with hints and an Effort group, picks go to the host, on the panel and Chat home", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("MODL")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [{ sessionId: SESSION_1, title: "Tidy Dictionary", updatedAt: Date.now() - 60_000 }],
    items: [
      { kind: "user", text: "What's in Todo?" },
      { kind: "assistant", id: "m1", text: "Nothing yet." },
    ],
  })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()
  const picker = panel.locator("[data-chat-model-picker]")
  const setModels = async () => (await sentCommands(page)).filter((c) => c.kind === "setModel")

  await caption(page, "The composer says what the next message runs on: Sonnet · Low")
  await expect(picker).toHaveText("Sonnet · Low")

  await caption(page, "It opens a menu: the models, each with a line on what it's for, then the effort levels")
  await picker.click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("group", { name: "Model" })).toBeVisible()
  await expect(menu.getByRole("group", { name: "Effort" })).toBeVisible()
  await expect(menu.getByRole("menuitemradio", { name: /^Sonnet/ })).toHaveAttribute("aria-checked", "true")
  await expect(menu.getByRole("menuitemradio", { name: /^Opus/ })).toContainText("Smartest, uses more of your Claude limit")
  await expect(menu.getByRole("menuitemradio", { name: /^Haiku/ })).toContainText("Fastest")
  await expect(menu.getByRole("menuitemradio")).toHaveText(["SonnetBalanced", "OpusSmartest, uses more of your Claude limit", "HaikuFastest", "Low", "Medium", "High", "Extra high", "Max"])
  await snapPair(page, "model-menu")

  await caption(page, "Picking a model and an effort sends each to the host; the menu stays open for the other")
  await menu.getByRole("menuitemradio", { name: /^Opus/ }).click()
  expect(await setModels()).toEqual([{ kind: "setModel", model: "opus", effort: "low" }])
  await emit(page, { kind: "modelChanged", model: "opus", effort: "low" })
  await expect(picker).toHaveText("Opus · Low")
  await menu.getByRole("menuitemradio", { name: "High", exact: true }).click()
  expect((await setModels()).at(-1)).toEqual({ kind: "setModel", model: "opus", effort: "high" })
  await emit(page, { kind: "modelChanged", model: "opus", effort: "high" })
  await expect(picker).toHaveText("Opus · High")
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  expect((await sentCommands(page)).filter((c) => c.kind === "stop")).toEqual([])

  await caption(page, "Chat home's composer has the same picker, on the same choice")
  await panel.getByRole("button", { name: "Open full" }).click()
  await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_1}`))
  await expect(page.locator("[data-chat-model-picker]")).toHaveText("Opus · High")
  await page.getByRole("link", { name: "Chat", exact: true }).click()
  await expect(page.locator("[data-chat-home]")).toBeVisible()
  const homePicker = page.locator("[data-chat-model-picker]")
  await expect(homePicker).toHaveText("Opus · High")
  await homePicker.click()
  await page.getByRole("menu").getByRole("menuitemradio", { name: /^Haiku/ }).click()
  expect((await setModels()).at(-1)).toEqual({ kind: "setModel", model: "haiku", effort: "high" })
})

test("CEL-257: Full access waits for the app's dialog, shows in the warning tone, and Shift+Tab leaves it and never turns it on", async ({ page, cello }) => {
  const key = uniqueKey("FULL")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    approvalMode: "auto",
  })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  const trigger = panel.locator("[data-chat-approval-mode]")
  const setModes = async () => (await sentCommands(page)).flatMap((c) => (c.kind === "setApprovalMode" ? [c.mode] : []))

  await caption(page, "Picking Full access asks the app; until its own dialog is answered the composer shows the mode as it stands")
  await trigger.click()
  await page.getByRole("menu").getByRole("menuitemradio", { name: /^Full access/ }).click()
  expect(await setModes()).toEqual(["full"])
  await expect(trigger).toHaveAttribute("data-chat-approval-mode", "auto")

  await caption(page, "Turned on: the composer says so in the warning tone, and the empty chat says what it means")
  await emit(page, { kind: "approvalModeChanged", mode: "full" })
  await expect(trigger).toHaveAttribute("data-chat-approval-mode", "full")
  await expect(trigger).toHaveAccessibleName("Approval mode: Full access")
  await expect(panel.locator("[data-chat-empty]")).toContainText("Full access is on: board changes, archive, and calls to other servers run without asking.")
  await page.mouse.move(0, 0)
  await snapPair(page, "full-access")
  await trigger.click()
  await expect(page.getByRole("menu").getByRole("menuitemradio", { name: /^Full access/ })).toBeChecked()
  await snapPair(page, "full-access-menu")
  await page.keyboard.press("Escape")

  await caption(page, "Shift+Tab goes from Full access to Ask, then between Ask and Auto")
  await panel.getByRole("textbox", { name: "Message Cello chat" }).focus()
  for (const mode of ["ask", "auto", "ask"] as const) {
    await page.keyboard.press("Shift+Tab")
    expect((await setModes()).at(-1)).toBe(mode)
    await emit(page, { kind: "approvalModeChanged", mode })
    await expect(trigger).toHaveAttribute("data-chat-approval-mode", mode)
  }
  expect((await setModes()).filter((m) => m === "full")).toHaveLength(1)
})

test("CEL-257: an app from before Full access offers Ask and Auto only", async ({ page, cello }) => {
  const key = uniqueKey("FULB")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(
    page,
    { ...initialChatState, status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } } },
    { features: [MCP_FEATURE, TOOLS_FEATURE] },
  )
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  await chatPanel(page).locator("[data-chat-approval-mode]").click()
  await expect(page.getByRole("menu").getByRole("menuitemradio")).toHaveText([/^Ask/, /^Auto/])
})

test("at its narrowest the panel's composer keeps Send and Stop in view: with Opus · Extra high, Auto and a task chip, the pickers shrink instead", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("NARW")
  await seedProject(cello, "Dictionary for travellers abroad", key)
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
    approvalMode: "auto",
    model: "opus",
    effort: "xhigh",
  })
  await page.goto(`/${key}/issues`)
  await addTasks(page, "Todo", ["Autocomplete flickers on slow 3G"])
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()

  await caption(page, "The panel at its 320px minimum, a task open so its chip rides in the toolbar")
  await animationsSettled(page)
  await dragChatEdge(page, -200)
  await expect(panel.getByRole("separator", { name: "Resize chat" })).toHaveAttribute("aria-valuenow", "320")
  await page.locator(`[data-task-key="${key}-1"]`).first().click()
  await expect(panel.locator(`[data-chat-task-chip="${key}-1"]`)).toBeVisible()
  await expect(panel.locator("[data-chat-model-picker]")).toHaveAttribute("data-chat-model-picker", "opus xhigh")
  await expect(panel.locator("[data-chat-approval-mode]")).toHaveAttribute("data-chat-approval-mode", "auto")
  // No room for the paperclip here; paste and drop still attach (CEL-245).
  await expect(panel.getByRole("button", { name: "Attach files" })).toBeHidden()
  const composer = panel.getByLabel("Message Cello chat")
  const box = panel.locator("[data-chat-composer]")
  const fits = async (name: string) => {
    const button = (await panel.getByRole("button", { name, exact: true }).boundingBox())!
    const frame = (await box.boundingBox())!
    expect(button.x).toBeGreaterThanOrEqual(frame.x)
    expect(button.x + button.width).toBeLessThanOrEqual(frame.x + frame.width)
  }
  await composer.fill("What's left in Todo?")
  await fits("Send")
  // The model and effort stay readable whole; the project picker and the chip give way.
  const modelPicker = panel.locator("[data-chat-model-picker]")
  expect(await modelPicker.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(modelPicker).toHaveText("Opus · Extra high")
  await page.mouse.move(0, 0)
  await snapPair(page, "composer-320")

  await caption(page, "While a reply runs, Stop takes Send's place and fits too")
  await emit(page, { kind: "userMessage", id: "u1", text: "What's left in Todo?" })
  await fits("Stop")
  expect(await modelPicker.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.mouse.move(0, 0)
  await snapPair(page, "composer-320-running")

  await caption(page, "Full access fits there too")
  await emit(page, { kind: "approvalModeChanged", mode: "full" })
  await expect(panel.locator("[data-chat-approval-mode]")).toHaveText(/^Full/)
  await fits("Stop")
  await snapPair(page, "composer-320-full")
})

test("files in chat: pick, paste and drop files into the composer, take one out, send them alone, and the message shows their chips (CEL-245)", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("FILE")
  await seedProject(cello, "Dictionary", key)
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
  })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  await expect(panel).toBeVisible()
  const composerFile = (name: string) => panel.locator(`[data-chat-composer-file="${name}"]`)

  await caption(page, "The paperclip picks files: each shows in the composer once the app has saved it")
  await expect(panel.getByRole("button", { name: "Attach files" })).toBeVisible()
  await panel.locator("[data-chat-file-picker]").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Pad Thai is a noodle dish.") })
  await expect(composerFile("notes.txt")).toBeVisible()
  await expect(composerFile("notes.txt")).not.toHaveAttribute("data-saving")

  await caption(page, "A pasted screenshot comes as a thumbnail, named screenshot.png, not image.png")
  await panel.getByRole("textbox", { name: "Message Cello chat" }).evaluate(async (box) => {
    const canvas = new OffscreenCanvas(40, 30)
    canvas.getContext("2d")!.fillRect(0, 0, 40, 30)
    const blob = await canvas.convertToBlob({ type: "image/png" })
    const data = new DataTransfer()
    data.items.add(new File([blob], "image.png", { type: "image/png" }))
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(composerFile("screenshot.png").locator("img")).toBeVisible()

  await caption(page, "A file dropped on the composer joins them, and its × takes it out")
  await panel.locator("[data-chat-composer]").evaluate((box) => {
    const data = new DataTransfer()
    data.items.add(new File(["%PDF-1.4"], "report.pdf", { type: "application/pdf" }))
    box.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }))
    box.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }))
  })
  await expect(composerFile("report.pdf")).toBeVisible()
  await snapPair(page, "files-composer")
  await panel.getByRole("button", { name: "Remove report.pdf" }).click()
  await expect(composerFile("report.pdf")).toHaveCount(0)
  expect(await attachedFiles(page)).toEqual([
    { name: "notes.txt", type: "text/plain", size: 26, view: false },
    { name: "screenshot.png", type: "image/png", size: expect.any(Number), view: false },
    { name: "report.pdf", type: "application/pdf", size: 8, view: false },
  ])

  await caption(page, "Files alone can be sent: the message says Attached files. and names the two left by id")
  await panel.getByRole("button", { name: "Send" }).click()
  const sends = (await sentCommands(page)).filter((c) => c.kind === "send")
  expect(sends).toEqual([expect.objectContaining({ kind: "send", text: "Attached files.", files: ["file-1", "file-2"] })])
  await expect(panel.locator("[data-chat-composer-files]")).toHaveCount(0)

  await caption(page, "The sent message shows each file as a chip with its size")
  await emit(page, {
    kind: "userMessage",
    id: "u1",
    text: "Attached files.",
    files: [
      { name: "notes.txt", type: "text/plain", size: 26 },
      { name: "screenshot.png", type: "image/png", size: 512 },
    ],
  })
  const chips = panel.locator("[data-chat-files] [data-chat-file]")
  await expect(chips).toHaveCount(2)
  await expect(chips.first()).toContainText("notes.txt")
  await expect(chips.last()).toContainText("screenshot.png")
})

test("task mentions: @ lists the project's tasks, @7 finds the ones whose number starts with 7, Enter puts the key in and doesn't send (CEL-250)", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("MENT")
  const project = await seedProject(cello, "Mentions", key)
  const { statuses } = await defaultWorkspace(cello)
  for (let i = 1; i <= 12; i++) {
    await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: project.id, title: `Task number ${i}`, statusId: statuses["Todo"]!.id }))
  }
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/Users/me/.local/bin/claude", version: "2.1.333" } },
  })
  await page.goto(`/${key}/issues`)
  await page.keyboard.press(modE)
  const panel = chatPanel(page)
  const box = panel.getByRole("textbox", { name: "Message Cello chat" })
  await expect(box).toBeVisible()
  const options = page.getByRole("option")

  await caption(page, "Typing @ lists the project's tasks, most recently changed first")
  await box.click()
  await box.pressSequentially("Look at @")
  await expect(options).toHaveCount(8)
  await expect(options.first()).toContainText(`${key}-12`)

  await caption(page, "@7 finds the tasks whose number starts with 7")
  await box.pressSequentially("7")
  await expect(options).toHaveCount(1)
  await expect(options.first()).toContainText(`${key}-7`)
  await expect(options.first()).toContainText("Task number 7")
  await snapPair(page, "mentions")

  await caption(page, "Enter picks it: the key goes in the message, and nothing is sent")
  await box.press("Enter")
  await expect(box).toHaveValue(`Look at ${key}-7 `)
  await expect(options).toHaveCount(0)
  expect((await sentCommands(page)).filter((c) => c.kind === "send")).toHaveLength(0)

  await caption(page, "@1 lists 1, 10, 11 and 12; Escape closes it, and the next Enter sends")
  await box.pressSequentially("and @1")
  await expect(options).toHaveCount(4)
  await box.press("Escape")
  await expect(options).toHaveCount(0)
  await caption(page, "A query no task matches says so")
  await box.pressSequentially(" @zzz")
  await expect(page.getByText("No tasks match")).toBeVisible()
  await snapPair(page, "mentions-none")
  await box.press("Escape")
  await box.press("Enter")
  await expect(panel.locator('[data-chat-item="user"]')).toHaveCount(1)
  expect((await sentCommands(page)).filter((c) => c.kind === "send")).toMatchObject([{ kind: "send", text: `Look at ${key}-7 and @1 @zzz` }])
})
