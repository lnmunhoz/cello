import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router"
import { describe, expect, it } from "vitest"
import { parseDocsSearch } from "../docs/search.ts"
import { embedSearch } from "./embed.ts"

/** The app's root search rules, with a project's Docs page and a task route under them, loaded at `url`. */
const routerAt = async (url: string) => {
  const root = createRootRoute(embedSearch)
  const docs = createRoute({ getParentRoute: () => root, path: "$projectKey/docs", validateSearch: parseDocsSearch })
  const task = createRoute({ getParentRoute: () => root, path: "$projectKey/$number" })
  const router = createRouter({ routeTree: root.addChildren([docs, task]), history: createMemoryHistory({ initialEntries: [url] }) })
  await router.load()
  return router
}

// buildLocation is what a navigation (a Link, navigate()) commits: the search after the middlewares.
describe("embedSearch: a page in a panel stays embedded however it navigates", () => {
  it("picking and clearing a Docs filter keeps ?embed", async () => {
    const router = await routerAt("/PRB/docs?embed=1")
    expect(router.buildLocation({ to: "/$projectKey/docs", params: { projectKey: "PRB" }, search: { kind: "spec" } }).search).toEqual({ embed: 1, kind: "spec" })
    expect(router.buildLocation({ to: "/$projectKey/docs", params: { projectKey: "PRB" }, search: {} }).search).toEqual({ embed: 1 })
  })

  it("going to another route keeps it too", async () => {
    const router = await routerAt("/PRB/docs?embed=1&kind=spec")
    expect(router.buildLocation({ to: "/$projectKey/$number", params: { projectKey: "PRB", number: "1" } }).search).toEqual({ embed: 1 })
  })

  it("never adds it to a page that wasn't embedded", async () => {
    const router = await routerAt("/PRB/docs")
    expect(router.buildLocation({ to: "/$projectKey/docs", params: { projectKey: "PRB" }, search: { kind: "spec" } }).search).toEqual({ kind: "spec" })
  })
})
