// CEL-45: a project's Activity tab. What happened to its tasks, docs and milestones, newest first under day
// headers, one row per change, with one actor's quick run of changes to a task folded into one row. Changes
// arrive live at the top; older pages load as you scroll; `?source=` filters by who made them; a task opens
// beside the feed. Agents here are the real CLI run as a Claude Code thread ("Claude Code") and an RPC
// client reporting "Codex"; the test's own RPC client is the human ("You").
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type { Browser, Page } from "@playwright/test"
import type { Project, Status } from "../packages/contract/src/entities.ts"
import type { PromiseClient } from "../packages/client/test/support/promiseClient.ts"
import { agentAs, animationsSettled, caption, captionWithUrl, contentAnimations, defaultWorkspace, expect, newCommandId, seedProject, taskPanel, test, uniqueKey } from "./fixtures.ts"
import { cello as cli, SHOTS, WEB_URL } from "./cli.ts"

const feed = (page: Page) => page.getByRole("region", { name: "Activity" })
const rows = (page: Page) => feed(page).locator("[data-activity-row]")
const sourceFilter = (page: Page) => page.getByRole("combobox", { name: "Source" })

interface Seeded {
  readonly project: Project
  readonly key: string
  readonly statuses: Record<string, Status>
}

const seed = async (rpc: PromiseClient, prefix: string, name: string): Promise<Seeded> => {
  const key = uniqueKey(prefix)
  const project = await seedProject(rpc, name, key)
  const { statuses } = await defaultWorkspace(rpc)
  return { project, key, statuses }
}

/** A task made by `rpc`'s actor in Todo; returns it. */
const createTask = async (rpc: PromiseClient, s: Seeded, title: string) =>
  (await rpc.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: s.project.id, title, statusId: s.statuses.Todo!.id }))).result

/** A markdown page published by the CLI (Claude Code) in the project. */
const publishPage = (key: string, title: string, body: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cello-e2e-activity-"))
  const file = path.join(dir, "page.md")
  fs.writeFileSync(file, `# ${title}\n\n${body}\n`)
  cli("doc", "publish", file, "--project", key)
  fs.rmSync(dir, { recursive: true, force: true })
}

test("CEL-45: a CLI move and a comment arrive live at the top of the Activity tab and fold into one row", async ({ page, cello }) => {
  const s = await seed(cello, "ACTL", "Activity live")
  await createTask(cello, s, "Fix the sidebar width")
  await page.goto(`/${s.key}/activity`)

  await caption(page, "The Activity tab: you made a task, so one row says so")
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page).first()).toContainText(`You created the task ${s.key}-1 Fix the sidebar width`)
  await expect(feed(page).getByRole("region", { name: "Today" })).toBeVisible()
  // Nothing arrived live yet: the first load doesn't animate, and an idle page runs nothing.
  await expect(rows(page).first()).not.toHaveAttribute("data-live")
  await animationsSettled(page)
  expect(await contentAnimations(page)).toBe(0)

  await caption(page, "An agent moves the task from the CLI: a new row opens at the top")
  cli("task", "move", `${s.key}-1`, "In Progress")
  await expect(rows(page)).toHaveCount(2)
  const top = rows(page).first()
  await expect(top).toHaveAttribute("data-live", "")
  await expect(top).toContainText(`Claude Code moved from Todo to In Progress ${s.key}-1 Fix the sidebar width`)
  await expect(top).toContainText("just now")
  const id = await top.getAttribute("data-activity-row")

  await caption(page, "Then it comments: the comment joins the same row, which lights up once")
  cli("task", "comment", `${s.key}-1`, "Found it: the min-width was missing.\n\nMore detail below.")
  await expect(rows(page)).toHaveCount(2)
  await expect(top).toHaveAttribute("data-activity-row", id!)
  await expect(top).toContainText("Claude Code moved from Todo to In Progress and commented")
  await expect(top.locator("[data-activity-quote]")).toContainText("Found it: the min-width was missing.")
  await expect(top.locator("[data-activity-quote]")).not.toContainText("More detail")
  await expect(top.locator("[data-activity-flash]")).toHaveCount(1)
  // The highlight fades and ends: the page is idle again.
  await animationsSettled(page)
  expect(await contentAnimations(page)).toBe(0)
})

test("CEL-45: the source filter shows All, You and each agent; it lives in ?source= and survives a reload", async ({ page, cello, baseURL }) => {
  const s = await seed(cello, "ACTF", "Activity filter")
  await createTask(cello, s, "Mine")
  cli("task", "create", "From Claude Code", "--project", s.key, "--status", "Todo")
  const codex = await agentAs(baseURL!, "Codex")
  await createTask(codex, s, "From Codex")
  await codex.close()
  await page.goto(`/${s.key}/activity`)
  await expect(rows(page)).toHaveCount(3)

  await caption(page, "The Source filter lists All, You, then the agents with changes here")
  await expect(sourceFilter(page)).toContainText("All")
  await sourceFilter(page).click()
  await expect(page.getByRole("option")).toHaveText(["All", "You", "Claude Code", "Codex"])

  await captionWithUrl(page, "Pick Codex: only its change shows, and the address says so")
  await page.getByRole("option", { name: "Codex", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${s.key}/activity\\?source=Codex$`))
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page).first()).toContainText("Codex created the task")
  await expect(rows(page).first()).toContainText("From Codex")
  // The filter stayed put while the feed under it reloaded: it keeps the focus.
  await expect(sourceFilter(page)).toBeFocused()

  await caption(page, "An agent new to the project makes a change: the filter lists it at once, though Codex's feed leaves it out")
  const gemini = await agentAs(baseURL!, "Gemini")
  await createTask(gemini, s, "From Gemini")
  await gemini.close()
  await sourceFilter(page).click()
  await expect(page.getByRole("option")).toHaveText(["All", "You", "Claude Code", "Codex", "Gemini"])
  await page.keyboard.press("Escape")
  await expect(rows(page)).toHaveCount(1)

  await captionWithUrl(page, "Reload: the filter stays")
  await page.reload()
  await expect(sourceFilter(page)).toContainText("Codex")
  await expect(rows(page)).toHaveCount(1)

  await captionWithUrl(page, "Pick You: only your own change")
  await sourceFilter(page).click()
  await page.getByRole("option", { name: "You", exact: true }).click()
  await expect(page).toHaveURL(/\?source=you$/)
  await expect(rows(page)).toHaveCount(1)
  await expect(rows(page).first()).toContainText("You created the task")

  await captionWithUrl(page, "Back to All: everyone's changes, Gemini's included, and the address loses ?source=")
  await sourceFilter(page).click()
  await page.getByRole("option", { name: "All", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${s.key}/activity$`))
  await expect(rows(page)).toHaveCount(4)
})

test("CEL-45: a task row docks the task beside the feed, keeping the filter; a doc row opens the doc; a milestone row its page", async ({ page, cello }) => {
  const s = await seed(cello, "ACTD", "Activity clicks")
  await createTask(cello, s, "Dock me beside the feed")
  await cello.run((c) => c["milestone.create"]({ commandId: newCommandId(), projectId: s.project.id, name: "M1", goal: "The first cut", targetDate: null }))
  publishPage(s.key, "Sidebar plan", "How the sidebar keeps its width.")
  await page.goto(`/${s.key}/activity?source=you`)
  await expect(rows(page)).toHaveCount(2)

  await captionWithUrl(page, "Click your task's row: it opens beside the feed, which stays as it was")
  await rows(page).filter({ hasText: "Dock me beside the feed" }).click()
  await expect(page).toHaveURL(new RegExp(`/${s.key}/activity/1\\?source=you$`))
  await expect(taskPanel(page, `${s.key}-1`)).toBeVisible()
  await expect(feed(page)).toBeVisible()
  await expect(rows(page).filter({ hasText: "Dock me beside the feed" })).toHaveAttribute("data-current", "")
  // The Activity tab stays selected, not Issues, and keeps the filter; so does the breadcrumb back to the feed.
  await expect(page.locator(`a[href="/${s.key}/activity?source=you"]`).last()).toHaveAttribute("data-status", "active")
  await expect(page.locator(`a[href="/${s.key}/issues"]`).filter({ hasText: "Issues" })).not.toHaveAttribute("data-status", "active")
  await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Activity", exact: true })).toBeVisible()

  await captionWithUrl(page, "Close it: back to the Activity tab with its filter")
  await taskPanel(page, `${s.key}-1`).getByRole("button", { name: "Close task" }).click()
  await expect(page).toHaveURL(new RegExp(`/${s.key}/activity\\?source=you$`))
  await expect(taskPanel(page, `${s.key}-1`)).toHaveCount(0)

  await captionWithUrl(page, "A milestone row opens the milestone's page")
  const milestoneRow = rows(page).filter({ hasText: "created the milestone M1" })
  await expect(milestoneRow).toHaveAttribute("data-activity-target", "milestone")
  await milestoneRow.click()
  await expect(page).toHaveURL(new RegExp(`/${s.key}/milestones/[^/]+$`))
  await expect(page.locator("[data-milestone-header=M1]")).toBeVisible()

  await captionWithUrl(page, "Back to everyone's changes: the agent's published page opens from its row")
  await page.goto(`/${s.key}/activity`)
  const docRow = rows(page).filter({ hasText: "Claude Code published the page “Sidebar plan”" })
  await expect(docRow).toHaveAttribute("data-activity-target", "document")
  await docRow.click()
  await expect(page).toHaveURL(new RegExp(`/${s.key}/pages/sidebar-plan$`))
  await expect(page.getByRole("article")).toContainText("How the sidebar keeps its width.")
})

test("CEL-45: older changes load as you scroll, and keep loading while a page folds into a few rows; the last ends with the first change", async ({ page, cello }) => {
  test.setTimeout(Math.max(test.info().timeout, 90_000))
  const s = await seed(cello, "ACTS", "Activity scroll")
  // 70 tasks (70 rows), then 40 quick edits to the newest, which fold into its row. Page one is the 50
  // newest changes: those 40 edits and the newest 10 tasks, only 10 rows, so the next page loads with no
  // scroll. Then the end is far below the screen until you scroll there.
  let last = await createTask(cello, s, "Task 1")
  for (let i = 2; i <= 70; i++) last = await createTask(cello, s, `Task ${i}`)
  for (let i = 1; i <= 40; i++) {
    last = (await cello.run((c) => c["task.update"]({ commandId: newCommandId(), id: last.id, expectedVersion: last.version, title: `Task 70, take ${i}` }))).result
  }
  await page.goto(`/${s.key}/activity`)

  await caption(page, "Page one folds into 10 rows, so the next page loads by itself: 60 rows")
  await expect(rows(page)).toHaveCount(60)
  await expect(rows(page).first()).toContainText("You created the task and changed the title")
  await expect(rows(page).first()).toContainText("Task 70, take 40")
  await expect(feed(page).locator("[data-activity-first]")).toHaveCount(0)

  await caption(page, "Scroll to the end: the last page loads, and ends with the project's first change")
  await feed(page).locator("[data-activity-end]").scrollIntoViewIfNeeded()
  await expect(rows(page)).toHaveCount(70)
  await expect(rows(page).last()).toContainText(`${s.key}-1 Task 1`)
  await expect(feed(page).locator("[data-activity-first]")).toHaveText("That’s the project’s first change.")
  // Older pages appear as they are: none of their rows came live.
  await expect(feed(page).locator("[data-activity-row][data-live]")).toHaveCount(0)
})

test("CEL-45: empty states, for a new project and for a source with nothing here", async ({ page, cello }) => {
  const s = await seed(cello, "ACTE", "Activity empty")

  await caption(page, "A new project: nothing has happened yet")
  await page.goto(`/${s.key}/activity`)
  await expect(page.locator("[data-activity-empty]")).toHaveText("Nothing has happened in this project yet.")
  await expect(rows(page)).toHaveCount(0)
  await expect(feed(page).locator("[data-activity-first]")).toHaveCount(0)

  await caption(page, "You add a task; filtered to Codex, there's still nothing")
  await createTask(cello, s, "Only mine")
  await expect(rows(page)).toHaveCount(1)
  await page.goto(`/${s.key}/activity?source=Codex`)
  await expect(sourceFilter(page)).toContainText("Codex")
  await expect(page.locator("[data-activity-empty]")).toHaveText("Nothing from Codex yet.")
})

/** Light and dark stills of a lived-in feed, the task docked, and a phone's width, each in its own unrecorded window. */
test("CEL-45: screenshots of the Activity tab, light and dark", async ({ browser, cello, baseURL }) => {
  const s = await seed(cello, "ACTP", "Cello")
  const sidebar = await createTask(cello, s, "Sidebar keeps its width after a reload")
  await createTask(cello, s, "Dark mode contrast on chips")
  await cello.run((c) => c["milestone.create"]({ commandId: newCommandId(), projectId: s.project.id, name: "M3", goal: "Watching agents at work", targetDate: null }))
  const codex = await agentAs(baseURL!, "Codex")
  const export_ = await createTask(codex, s, "Export the board as CSV")
  await codex.run((c) => c["task.move"]({ commandId: newCommandId(), id: export_.id, statusId: s.statuses["In Progress"]!.id }))
  await codex.close()
  cli("task", "move", sidebar.key, "In Progress")
  cli("task", "comment", sidebar.key, "Found it: the stored width was read before the layout mounted.")
  publishPage(s.key, "Sidebar width plan", "Read the stored width once, before the first paint.")
  cli("task", "move", sidebar.key, "Done")

  for (const colorScheme of ["light", "dark"] as const) {
    await shoot(browser, colorScheme, { width: 1440, height: 900 }, `/${s.key}/activity`, `activity-${colorScheme}`)
    await shoot(browser, colorScheme, { width: 1440, height: 900 }, `/${s.key}/activity/1`, `activity-docked-${colorScheme}`)
    await shoot(browser, colorScheme, { width: 390, height: 844 }, `/${s.key}/activity`, `activity-phone-${colorScheme}`)
  }
})

async function shoot(browser: Browser, colorScheme: "light" | "dark", viewport: { width: number; height: number }, url: string, name: string) {
  const context = await browser.newContext({ baseURL: WEB_URL, viewport, colorScheme, deviceScaleFactor: 2 })
  const page = await context.newPage()
  await page.goto(url)
  await expect(rows(page).first()).toBeVisible()
  await expect(feed(page).locator("[data-activity-first]")).toBeVisible()
  await animationsSettled(page)
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  await context.close()
}
