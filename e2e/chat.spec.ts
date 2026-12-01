// Docked Cello chat panel (CEL-153, slice 4): states, streaming, folded lookups, live task keys,
// project picker, threads menu (list, search, inline rename, immediate delete, read-only & expired),
// keyboard shortcuts (⌘E / Ctrl+E, Esc), resize/open persistence, and light/dark visual screenshots.
import * as fs from "node:fs"
import * as path from "node:path"
import type { ChatCommand, ChatEvent, ChatState } from "../packages/domain/src/chat.ts"
import { initialChatState } from "../packages/domain/src/chat.ts"
import { addTasks, animationsSettled, caption, expect, seedProject, test, uniqueKey } from "./fixtures.ts"
import type { Page } from "@playwright/test"

const SHOTS_DIR = path.resolve(import.meta.dirname, "videos/evidence")
const SESSION_1 = "6f1c2a52-3b5e-4c43-9d8e-1a2b3c4d5e6f"
const SESSION_2 = "0b9e6a1c-8d7f-4e3a-b2c1-a1b2c3d4e5f6"
const SESSION_3 = "9c4d2e1f-5a6b-4d7e-8f9a-0b1c2d3e4f5a"

declare global {
  interface Window {
    __fakeChat?: {
      emit: (event: ChatEvent) => void
      commands: ChatCommand[]
    }
  }
}

/** Injects a scripted `window.celloDesktop.chat` bridge before the page boots. */
const installFakeChat = async (page: Page, initial: ChatState = initialChatState) => {
  await page.addInitScript((snap: ChatState) => {
    const listeners = new Set<(entry: { seq: number; event: ChatEvent }) => void>()
    const commands: ChatCommand[] = []
    let seq = 0
    window.__fakeChat = {
      commands,
      emit(event: ChatEvent) {
        const entry = { seq: ++seq, event }
        for (const l of listeners) l(entry)
      },
    }
    window.celloDesktop = {
      isDesktop: true,
      openPanel() {},
      closePanel() {},
      chat: {
        onEvent(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        snapshot() {
          return Promise.resolve({ seq, state: snap })
        },
        command(cmd) {
          commands.push(cmd)
        },
      },
    }
  }, initial)
}

const emit = (page: Page, event: ChatEvent) => page.evaluate((ev) => window.__fakeChat?.emit(ev), event)
const sentCommands = (page: Page) => page.evaluate(() => window.__fakeChat?.commands ?? [])

const setTheme = async (page: Page, dark: boolean) => {
  await page.evaluate((isDark) => {
    document.documentElement.classList.toggle("dark", isDark)
    try {
      localStorage.setItem("cello:theme", isDark ? "dark" : "light")
    } catch {}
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

/** Drags the chat panel's left resize handle by `dx` px (negative widens the panel). */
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
  const key = uniqueKey("THAI")
  const otherKey = uniqueKey("BOX")
  await seedProject(cello, "ThaiLookup", key)
  await seedProject(cello, "box", otherKey)
  await installFakeChat(page, initialChatState)

  await page.goto(`/${key}/issues`)
  await addTasks(page, "Todo", ["Autocomplete flickers on slow 3G", "Dark mode for word cards"])
  await addTasks(page, "In Progress", ["Search: rank exact matches above prefix matches"])

  await caption(page, "Open chat from the sidebar: quiet checking state before status arrives")
  await expect(chatToggle(page)).toContainText(process.platform === "darwin" ? "⌘E" : "Ctrl+E")
  await chatToggle(page).click()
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
  await expect(panel.locator("[data-chat-project-picker]")).toContainText("ThaiLookup")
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
  // Back to ThaiLookup resets it to ThaiLookup.
  await page.locator(`[data-project-key="${key}"]`).click()
  await expect(panel.locator("[data-chat-project-picker]")).toContainText("ThaiLookup")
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
  await dragChatEdge(page, -60)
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

test("threads menu: flat recent list, search, inline rename, immediate delete, read-only and expired threads", async ({
  page,
  cello,
}) => {
  const key = uniqueKey("THRD")
  await seedProject(cello, "ThaiLookup", key)
  const now = Date.now()
  const longTitle = "Long stored thread title from Claude Code that exceeds sixty characters easily"
  const readyState: ChatState = {
    ...initialChatState,
    status: { status: "ready", detail: null, claude: { path: "/bin/claude", version: "2.1.333" } },
    sessionId: SESSION_1,
    threads: [
      { sessionId: SESSION_1, title: "ThaiLookup search ideas", updatedAt: now - 5 * 60_000 },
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
  await chatToggle(page).click()
  const panel = chatPanel(page)
  await expect(panel.locator("[data-chat-threads-trigger]")).toContainText("ThaiLookup search ideas")

  await caption(page, "Threads menu: flat Recent threads list, search, inline rename and delete")
  await panel.locator("[data-chat-threads-trigger]").click()
  const menu = page.locator("[data-chat-threads-menu]")
  await expect(menu).toBeVisible()
  await expect(menu).toContainText("Recent threads")
  await expect(menu.locator("[data-chat-thread-row]")).toHaveCount(3)
  await expect(menu).not.toContainText("All threads in Chat home")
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
  await seedProject(cello, "ThaiLookup", key)
  await installFakeChat(page, {
    ...initialChatState,
    status: { status: "off", detail: null, claude: null },
  })

  await page.goto(`/${key}/issues`)
  await chatToggle(page).click()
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
