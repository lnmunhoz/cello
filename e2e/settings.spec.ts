// Settings: workspaces, search and builds, plus the board's hidden-columns strip. Columns are edited on the
// board (CEL-234; e2e/columns.spec.ts), so Settings only points there.
// A column change reaches every project in a workspace, so those tests make a workspace of their own.
import {
  addTasks,
  caption,
  column,
  createProject,
  createProjectHere,
  expect,
  newCommandId,
  openNewWorkspace,
  projectLink,
  projectLinks,
  sidebarSettings,
  switchWorkspace,
  test,
  uniqueKey,
} from "./fixtures.ts"
import { expectLeftAligned } from "./cli.ts"

test("CEL-234: Settings has no column editor; it says columns are edited on the board", async ({ page }) => {
  await page.goto("/settings")
  const columns = page.getByRole("region", { name: "Columns", exact: true })
  await expect(columns).toContainText("Columns are edited on the board: use a column's ⋯ menu.")
  await expect(page.getByRole("list", { name: "Statuses" })).toHaveCount(0)
  await expect(page.getByRole("region", { name: "Statuses", exact: true })).toHaveCount(0)
})

test("hidden columns: a hidden column folds into the strip, and a click shows it again", async ({ page, cello }) => {
  const key = uniqueKey("HIDE")
  const name = `Hidden ${key}`
  await page.goto("/")
  await openNewWorkspace(page, name)
  await createProjectHere(page, "Hidden columns test", key)
  await addTasks(page, "In Progress", ["Check the release notes"])

  await caption(page, "Hide In Progress")
  const workspaceId = (await cello.run((c) => c["snapshot.get"]({}))).workspaces.find((w) => w.name === name)!.id
  const statuses = (await cello.run((c) => c["snapshot.get"]({ scope: { workspaceId } }))).statuses
  const inProgress = statuses.find((s) => s.name === "In Progress")!
  await cello.run((c) => c["status.update"]({ commandId: newCommandId(), id: inProgress.id, hidden: true }))

  await caption(page, "In Progress folds into the strip on the right, with its count")
  await projectLink(page, key).click()
  const strip = page.getByRole("complementary", { name: "Hidden columns" })
  await expect(column(page, "In Progress")).toHaveCount(0)
  await expect(strip.getByRole("button", { name: /In Progress/ })).toContainText("1")

  await caption(page, "Click it: the column opens with its card")
  await strip.getByRole("button", { name: /In Progress/ }).click()
  await expect(column(page, "In Progress").locator(`[data-task-key="${key}-1"]`)).toBeVisible()
  await expect(strip.getByRole("button", { name: /In Progress/ })).toHaveCount(0)

  await caption(page, "Fold it again")
  await page.getByRole("button", { name: "Fold In Progress" }).click()
  await expect(column(page, "In Progress")).toHaveCount(0)
  await expect(strip.getByRole("button", { name: /In Progress/ })).toBeVisible()
})

test("CEL-164: the main Settings has only global things", async ({ page }) => {
  await page.goto("/settings")
  await caption(page, "Columns, Workspaces, Search and Builds: nothing per project")
  for (const name of ["Columns", "Workspaces", "Search", "Builds"]) await expect(page.getByRole("region", { name, exact: true })).toBeVisible()
  // Each project's own, on its Settings tab (CEL-164).
  for (const name of ["Labels", "Testing"]) await expect(page.getByRole("region", { name, exact: true })).toHaveCount(0)
  await expect(page.getByRole("combobox", { name: /of project$/ })).toHaveCount(0)
})

test("CEL-164: the main Settings column starts at the left edge, at any width", async ({ page }) => {
  await page.goto("/settings")
  const scroller = page.locator("[data-settings-scroller]")
  const first = page.getByRole("region", { name: "Columns", exact: true })
  for (const width of [1440, 1100, 900]) {
    await caption(page, `${width} px wide: Settings starts at the left edge`)
    await page.setViewportSize({ width, height: 900 })
    await expectLeftAligned(scroller, first)
  }
})

test("workspaces: create a second workspace and switch; each lists its own projects", async ({ page }) => {
  const key = uniqueKey("HOME")
  const side = uniqueKey("SIDE")
  await createProject(page, "Home project", key)

  await openNewWorkspace(page, `Side projects ${side}`)
  await caption(page, "The new workspace starts empty")
  await expect(page.getByText("No projects yet")).toBeVisible()
  await expect(projectLinks(page)).toHaveCount(0)
  await createProjectHere(page, "Side app", side)
  await expect(projectLinks(page)).toHaveText(["Side app"])
  await expect(column(page, "Todo")).toBeVisible()

  await caption(page, "Switch back to Personal")
  await switchWorkspace(page, "Personal")
  await expect(projectLink(page, key)).toBeVisible()
  await expect(projectLink(page, side)).toHaveCount(0)
  await projectLink(page, key).click()
  await expect(page).toHaveURL(new RegExp(`/${key}/issues$`))
})
