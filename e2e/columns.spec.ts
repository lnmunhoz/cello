// CEL-234: custom columns on the board — + Column, column menu (rename, colour, kind, move
// left/right, hide/show, delete), refusals, multi-project delete dialog + history, and light/dark stills.
// Each test creates its own workspace so column edits never touch the default Personal workspace.
import * as path from "node:path"
import type { Locator, Page } from "@playwright/test"
import { SHOTS, WEB_URL } from "./cli.ts"
import {
  addTasks,
  animationsSettled,
  caption,
  card,
  column,
  contentAnimations,
  createProjectHere,
  expect,
  newCommandId,
  openNewWorkspace,
  projectLink,
  switchWorkspace,
  taskPanel,
  test,
  uniqueKey,
} from "./fixtures.ts"

/** The board's column headings, left to right (unfolded hidden columns too). */
const columnHeadings = (page: Page) => page.locator("section[data-column] header h2")

/** Opens a column's ⋯ menu by hovering the header so the quiet trigger appears, then clicking it. */
async function openColumnMenu(page: Page, name: string): Promise<Locator> {
  const header = column(page, name).locator("header")
  await header.hover()
  const trigger = column(page, name).getByRole("button", { name: `${name} column options` })
  await trigger.click()
  const menu = page.getByRole("menu").first()
  await expect(menu).toBeVisible()
  return menu
}

test("CEL-234: + Column, rename with clash check, recolour, change kind, move left/right, hide and show", async ({ page }) => {
  const key = uniqueKey("COLS")
  const workspace = `Cols ${key}`
  await page.goto("/")
  await openNewWorkspace(page, workspace)
  await createProjectHere(page, "Columns flow", key)

  await expect(column(page, "Done")).toBeVisible()
  // Header at rest: no animations, and the ⋯ button is hidden until hover/focus.
  expect(await contentAnimations(page)).toBe(0)
  const doneTrigger = column(page, "Done").getByRole("button", { name: "Done column options" })
  await expect(doneTrigger).toHaveCSS("opacity", "0")

  await caption(page, "Hover a column's status icon: the tooltip names its kind")
  await column(page, "In Progress").locator("header svg").first().hover()
  await expect(page.getByRole("tooltip")).toHaveText("Active")

  await caption(page, "Click + Column, type Review and press Enter: lands after the last visible column")
  await page.getByRole("button", { name: "Add column" }).click()
  const newInput = page.getByLabel("New column name")
  await expect(newInput).toBeFocused()
  await newInput.fill("Review")
  await newInput.press("Enter")
  await expect(column(page, "Review")).toBeVisible()
  await expect(column(page, "Review")).not.toHaveAttribute("data-status-id", /^optimistic:/)
  await expect(columnHeadings(page)).toHaveText(["Todo", "In Progress", "Done", "Review"])

  await caption(page, "Right-click Review's header → Rename to a clashing name: inline error, no toast")
  await column(page, "Review").locator("header").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Rename" }).click()
  const renameInput = page.getByLabel("Rename Review")
  await expect(renameInput).toBeFocused()
  await renameInput.fill("Todo")
  await renameInput.press("Enter")
  await expect(column(page, "Review").getByRole("alert")).toContainText("Todo is already a status")
  await expect(page.locator("[data-type='error']")).toHaveCount(0)
  await renameInput.press("Escape")
  await expect(renameInput).toHaveCount(0)
  await expect(column(page, "Review").getByRole("button", { name: "Review column options" })).toBeFocused()

  await caption(page, "Clash again, then click away: the rename closes, Review keeps its name")
  await column(page, "Review").locator("header").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Rename" }).click()
  await expect(renameInput).toBeFocused()
  await renameInput.fill("Todo")
  await renameInput.press("Enter")
  await expect(column(page, "Review").getByRole("alert")).toContainText("Todo is already a status")
  await expect(renameInput).toBeFocused()
  await renameInput.blur()
  await expect(renameInput).toHaveCount(0)
  await expect(column(page, "Review").locator("header h2")).toHaveText("Review")

  await caption(page, "Rename Review to QA")
  await openColumnMenu(page, "Review")
  await page.getByRole("menuitem", { name: "Rename" }).click()
  const qaInput = page.getByLabel("Rename Review")
  await expect(qaInput).toBeFocused()
  await qaInput.fill("QA")
  await qaInput.press("Enter")
  await expect(column(page, "QA")).toBeVisible()
  await expect(column(page, "QA").getByRole("button", { name: "QA column options" })).toBeFocused()

  await caption(page, "Colour ▸ Violet")
  await openColumnMenu(page, "QA")
  await page.getByRole("menuitem", { name: "Colour" }).hover()
  await page.getByRole("menuitemradio", { name: "Violet" }).click()
  await expect(column(page, "QA").locator("header svg circle").first()).toHaveAttribute("stroke", /^#bb87fc$/i)

  await caption(page, "Kind ▸ Not started")
  await openColumnMenu(page, "QA")
  await page.getByRole("menuitem", { name: "Kind" }).hover()
  await page.getByRole("menuitemradio", { name: /Not started/ }).click()
  await column(page, "QA").locator("header svg").first().hover()
  await expect(page.getByRole("tooltip")).toHaveText("Not started")

  await caption(page, "Move left: QA moves before Done, focus follows its ⋯ button, live region announces it")
  const live = page.locator("[data-column-announce]")
  await expect(live).toHaveAttribute("role", "status")
  await expect(live).toHaveAttribute("aria-live", "polite")
  await openColumnMenu(page, "QA")
  await page.getByRole("menuitem", { name: "Move left" }).click()
  await expect(columnHeadings(page)).toHaveText(["Todo", "In Progress", "QA", "Done"])
  await expect(column(page, "QA").getByRole("button", { name: "QA column options" })).toBeFocused()
  await expect(live).toHaveText("QA moved to position 3 of 4")

  await caption(page, "Move right: QA moves back after Done")
  await openColumnMenu(page, "QA")
  await page.getByRole("menuitem", { name: "Move right" }).click()
  await expect(columnHeadings(page)).toHaveText(["Todo", "In Progress", "Done", "QA"])
  await expect(live).toHaveText("QA moved to position 4 of 4")

  await caption(page, "Hide QA via its menu: it folds into Hidden columns")
  await openColumnMenu(page, "QA")
  await page.getByRole("menuitem", { name: "Hide column" }).click()
  const strip = page.getByRole("complementary", { name: "Hidden columns" })
  await expect(column(page, "QA")).toHaveCount(0)
  await expect(strip.getByRole("button", { name: /QA/ })).toBeVisible()

  await caption(page, "Unfold QA and choose Show column: it returns to the board")
  await strip.getByRole("button", { name: /QA/ }).click()
  await expect(column(page, "QA")).toBeVisible()
  await openColumnMenu(page, "QA")
  await page.getByRole("menuitem", { name: "Show column" }).click()
  await expect(strip.getByRole("button", { name: /QA/ })).toHaveCount(0)
  await expect(column(page, "QA")).toBeVisible()
})

test("CEL-234: delete a column with cards from two projects, refuse last Done delete, delete an empty column", async ({ page }) => {
  const shopKey = uniqueKey("SHOP")
  const apiKey = uniqueKey("APIP")
  const workspace = `Del ${shopKey}`
  await page.goto("/")
  await openNewWorkspace(page, workspace)
  await createProjectHere(page, "Acme Shop", shopKey)

  await caption(page, "Add Review and move it before Done")
  await page.getByRole("button", { name: "Add column" }).click()
  await page.getByLabel("New column name").fill("Review")
  await page.getByLabel("New column name").press("Enter")
  await expect(column(page, "Review")).toBeVisible()
  await expect(column(page, "Review")).not.toHaveAttribute("data-status-id", /^optimistic:/)
  await openColumnMenu(page, "Review")
  await page.getByRole("menuitem", { name: "Move left" }).click()
  await expect(columnHeadings(page)).toHaveText(["Todo", "In Progress", "Review", "Done"])

  await addTasks(page, "Review", ["Checkout button spacing", "Cart totals rounding"])
  await createProjectHere(page, "Acme API", apiKey)
  await addTasks(page, "Review", ["Webhook retry backoff"])

  await caption(page, "Done is the last Done column: Delete column… is disabled with its reason")
  await openColumnMenu(page, "Done")
  const deleteDone = page.getByRole("menuitem", { name: /Delete column…/ })
  await expect(deleteDone).toHaveAttribute("aria-disabled", "true")
  await expect(deleteDone).toContainText("Done is the last Done column: make another column Done first")
  await page.keyboard.press("Escape")

  await caption(page, "Delete Review: dialog counts tasks across both projects and defaults to In Progress")
  await projectLink(page, shopKey).click()
  await expect(column(page, "Review").locator("[data-task-key]")).toHaveCount(2)
  await openColumnMenu(page, "Review")
  await page.getByRole("menuitem", { name: "Delete column…" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText("3 tasks across 2 projects: Acme API 1 · Acme Shop 2")
  const picker = dialog.getByRole("combobox", { name: "Move them to" })
  await expect(picker).toContainText("In Progress")
  await expect(dialog).toContainText(`Review leaves every board in ${workspace}. Each task's history says why it moved.`)

  await caption(page, "Pick Todo as the target and delete Review")
  await picker.click()
  await page.getByRole("option", { name: "Todo", exact: true }).click()
  await expect(picker).toContainText("Todo")
  await dialog.getByRole("button", { name: "Move 3 tasks and delete" }).click()
  await expect(dialog).toBeHidden()
  await expect(column(page, "Review")).toHaveCount(0)
  await expect(column(page, "Todo").locator(`[data-task-key="${shopKey}-1"]`)).toBeVisible()
  await expect(column(page, "Todo").locator(`[data-task-key="${shopKey}-2"]`)).toBeVisible()

  await caption(page, "Open the moved card: History says when Review was deleted")
  await card(page, `${shopKey}-1`).click()
  const panel = taskPanel(page, `${shopKey}-1`)
  await expect(panel).toBeVisible()
  await expect(panel).toContainText("when Review was deleted")
  await panel.getByRole("button", { name: "Close task" }).click()

  await caption(page, "Switch to Acme API: its task moved to Todo too")
  await projectLink(page, apiKey).click()
  await expect(column(page, "Todo").locator(`[data-task-key="${apiKey}-1"]`)).toBeVisible()

  await caption(page, "Empty column: deletes cleanly with no target picker")
  await page.getByRole("button", { name: "Add column" }).click()
  await page.getByLabel("New column name").fill("Scratch")
  await page.getByLabel("New column name").press("Enter")
  await expect(column(page, "Scratch")).toBeVisible()
  await expect(column(page, "Scratch")).not.toHaveAttribute("data-status-id", /^optimistic:/)
  await openColumnMenu(page, "Scratch")
  await page.getByRole("menuitem", { name: "Delete column…" }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(`No tasks are in Scratch in any project. It leaves every board in ${workspace}.`)
  await expect(dialog.getByRole("combobox", { name: "Move them to" })).toHaveCount(0)
  await dialog.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(column(page, "Scratch")).toHaveCount(0)
})

test("CEL-234: a task lands in a column while its delete dialog is open: the dialog shows the server's reason and the target picker", async ({ page, cello }) => {
  const key = uniqueKey("LATE")
  const wsName = `Late ${key}`
  const ws = (await cello.run((c) => c["workspace.create"]({ commandId: newCommandId(), name: wsName }))).result
  const scratch = (await cello.run((c) => c["status.create"]({ commandId: newCommandId(), workspaceId: ws.id, name: "Scratch", color: "#26b5ce" }))).result
  const project = (await cello.run((c) => c["project.create"]({ commandId: newCommandId(), workspaceId: ws.id, name: "Late", key }))).result
  // The page's /rpc socket goes through the test, which can hold back task.created as if it were still on
  // its way. Held, not dropped: the event stream waits for the page to take each frame.
  let holding = false
  const held: Array<string | Buffer> = []
  let release = () => {}
  await page.routeWebSocket(/\/rpc$/, (route) => {
    const server = route.connectToServer()
    server.onMessage((frame) => {
      if (holding && String(frame).includes('"task.created"')) return void held.push(frame)
      route.send(frame)
    })
    release = () => {
      holding = false
      for (const frame of held.splice(0)) route.send(frame)
    }
  })
  await page.goto("/")
  await switchWorkspace(page, wsName)
  await projectLink(page, key).click()

  await caption(page, "Open Delete column… on the empty Scratch column")
  await openColumnMenu(page, "Scratch")
  await page.getByRole("menuitem", { name: "Delete column…" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("No tasks are in Scratch in any project.")

  await caption(page, "Meanwhile a task lands in Scratch; this page hasn't heard yet. Delete: the server refuses and names why")
  holding = true
  await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: project.id, title: "Arrived late", statusId: scratch.id }))
  await dialog.getByRole("button", { name: "Delete", exact: true }).click()
  const picker = dialog.getByRole("combobox", { name: "Move them to" })
  await expect(picker).toContainText("In Progress")
  await expect(dialog).toContainText("Scratch has 1 task: name a column to move them to")
  expect(held.length, "the page hadn't heard of the task when it asked").toBeGreaterThan(0)
  release()

  await caption(page, "Move them to In Progress and delete")
  await dialog.getByRole("button", { name: /and delete$/ }).click()
  await expect(dialog).toBeHidden()
  await expect(column(page, "Scratch")).toHaveCount(0)
})

test("CEL-234: light and dark screenshots of the board at rest, column menu submenus, and delete dialog", async ({ browser, cello }) => {
  const shopKey = uniqueKey("SHT")
  const apiKey = uniqueKey("API")
  const wsName = `Shots ${shopKey}`
  const ws = (await cello.run((c) => c["workspace.create"]({ commandId: newCommandId(), name: wsName }))).result
  const snap = await cello.run((c) => c["snapshot.get"]({ scope: { workspaceId: ws.id } }))
  const byName = Object.fromEntries(snap.statuses.filter((s) => s.workspaceId === ws.id).map((s) => [s.name, s]))
  const review = (await cello.run((c) => c["status.create"]({
    commandId: newCommandId(),
    workspaceId: ws.id,
    name: "Review",
    color: "#26b5ce",
    category: "started",
    before: byName["In Progress"]!.id,
    after: byName["Done"]!.id,
  }))).result
  const shop = (await cello.run((c) => c["project.create"]({ commandId: newCommandId(), workspaceId: ws.id, name: "Acme Shop", key: shopKey }))).result
  const api = (await cello.run((c) => c["project.create"]({ commandId: newCommandId(), workspaceId: ws.id, name: "Acme API", key: apiKey }))).result
  await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: shop.id, title: "Checkout layout polish", statusId: byName["Todo"]!.id }))
  await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: shop.id, title: "Shipping estimate rules", statusId: byName["In Progress"]!.id }))
  await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: shop.id, title: "Verify invoice PDF", statusId: review.id }))
  await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: shop.id, title: "Tax summary copy", statusId: review.id }))
  await cello.run((c) => c["task.create"]({ commandId: newCommandId(), projectId: api.id, title: "Webhook signing header", statusId: review.id }))

  for (const colorScheme of ["light", "dark"] as const) {
    const context = await browser.newContext({ baseURL: WEB_URL, viewport: { width: 1440, height: 900 }, colorScheme })
    const page = await context.newPage()
    await page.goto("/")
    await switchWorkspace(page, wsName)
    await projectLink(page, shopKey).click()
    await expect(column(page, "Review").locator("[data-task-key]")).toHaveCount(2)
    // Collapse the filter rail so all four visible columns and + Column fit in the frame.
    const hideFilters = page.getByRole("button", { name: "Hide filters" })
    if (await hideFilters.isVisible()) await hideFilters.click()

    // 1. Header at rest (⋯ hidden, + Column visible after Done)
    await page.getByRole("button", { name: "Collapse sidebar" }).click()
    await page.mouse.move(10, 10)
    await animationsSettled(page)
    await page.screenshot({ path: path.join(SHOTS, `columns-board-rest-${colorScheme}.png`) })

    // 2. Column menu + Kind submenu open
    await openColumnMenu(page, "Review")
    await page.getByRole("menuitem", { name: "Kind" }).hover()
    await expect(page.getByRole("menuitemradio", { name: /Active/ })).toBeVisible()
    await animationsSettled(page)
    await page.screenshot({ path: path.join(SHOTS, `columns-menu-kind-${colorScheme}.png`) })

    // 3. Column menu + Colour submenu open
    await page.getByRole("menuitem", { name: "Colour" }).hover()
    await expect(page.getByRole("menuitemradio", { name: "Cyan" })).toBeVisible()
    await animationsSettled(page)
    await page.screenshot({ path: path.join(SHOTS, `columns-menu-color-${colorScheme}.png`) })

    // 4. Delete dialog open with multi-project counts. Escape closes one level at a time: the Colour submenu
    // first, then the menu (the menu pattern; @ui-sdk/react does it for a hovered-open submenu since beta.23).
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menuitemradio", { name: "Cyan" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await openColumnMenu(page, "Review")
    await page.getByRole("menuitem", { name: "Delete column…" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText("3 tasks across 2 projects")
    await animationsSettled(page)
    await page.screenshot({ path: path.join(SHOTS, `columns-delete-dialog-${colorScheme}.png`) })

    await context.close()
  }
})
