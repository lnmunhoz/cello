import { ActivityPage } from "../activity/ActivityPage.tsx"
import { parseActivitySearch } from "../activity/source.ts"
import { createRootRoute, createRoute, createRouter, Navigate, notFound, redirect, retainSearchParams, useParams } from "@tanstack/react-router"
import { ChatHomePage } from "../chat/ChatHome.tsx"
import { parseChatSearch } from "../chat/chatHomeState.ts"
import { DocsPage } from "../docs/DocsPage.tsx"
import { PageReader } from "../docs/PageReader.tsx"
import { parseDocsSearch, parsePageSearch } from "../docs/search.ts"
import { IssuesPage } from "../issues/IssuesPage.tsx"
import { parseIssuesSearch, type IssuesSearch } from "../issues/layout.ts"
import { embedSearch } from "../lib/embed.ts"
import { MilestonePage } from "../milestones/MilestonePage.tsx"
import { MilestonesPage } from "../milestones/MilestonesPage.tsx"
import { Overview } from "../project/Overview.tsx"
import { ProjectLayout } from "../project/ProjectLayout.tsx"
import { BuildsPage } from "../settings/BuildsPage.tsx"
import { ProjectSettings } from "../settings/ProjectSettings.tsx"
import { parseSettingsSearch } from "../settings/search.ts"
import { Settings } from "../settings/Settings.tsx"
import { parseTaskSearch } from "../task/view.ts"
import { ReleaseNotesPage, ReleasesPage } from "../updates/ReleasesPage.tsx"
import { parseViewerSearch } from "../viewer/search.ts"
import { isEmbedded } from "../viewer/viewer.ts"
import { AppShell, EmbeddedShell } from "./AppShell.tsx"
import { Home } from "./Home.tsx"
import { RouteNotFound } from "./NotFound.tsx"
import type { SearchParams } from "../lib/searchParams.ts"

// Inside a panel (the viewer's iframe, the desktop app's native panel), pages show without the sidebar,
// and every navigation keeps `?embed` (so their task keys still open the task in the main window).
const embedded = isEmbedded({ self: window.self, top: window.top, search: window.location.search })
// `?viewer=…` (CEL-117): what the side panel shows, on any route; navigations drop it unless they keep it.
const root = createRootRoute({
  component: embedded ? EmbeddedShell : AppShell,
  validateSearch: (search: SearchParams) => ({ ...embedSearch.validateSearch(search), ...parseViewerSearch(search) }),
  search: embedSearch.search,
})

const home = createRoute({ getParentRoute: () => root, path: "/", component: Home })
// `?project=KEY` is the old address of a project's settings: they're on its Settings tab now (CEL-164).
const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  component: Settings,
  validateSearch: parseSettingsSearch,
  beforeLoad: ({ search }) => {
    if (search.project) redirect({ to: "/$projectKey/settings", params: { projectKey: search.project }, replace: true, throw: true })
  },
})
// Settings → Builds (CEL-50). Static routes win over `$projectKey`; each top-level word is reserved as a
// project key (reservedKeyProblem in packages/domain/src/taskKey.ts).
const builds = createRoute({ getParentRoute: () => root, path: "/builds", component: BuildsPage })
// Settings → Releases (CEL-140): Cello.app's releases on GitHub, and one release's notes (What's new).
const releases = createRoute({ getParentRoute: () => root, path: "/releases", component: ReleasesPage })
const release = createRoute({ getParentRoute: () => root, path: "/releases/$version", component: ReleaseNotesPage })
// Cello chat home and centered thread (CEL-153, slice 6). Same component so switching home ↔ thread keeps state.
const chat = createRoute({ getParentRoute: () => root, path: "/chat", component: ChatHomePage, validateSearch: parseChatSearch })
const chatThread = createRoute({ getParentRoute: () => root, path: "/chat/$sessionId", component: ChatHomePage, validateSearch: parseChatSearch })

// `?layout=list` picks the Issues layout, `?order=newest` its ordering and `?group=milestone` the board's swimlanes (CEL-132); every link inside the project keeps them, so opening and closing tasks stays as it was.
const project = createRoute({
  getParentRoute: () => root,
  path: "$projectKey",
  component: ProjectLayout,
  validateSearch: parseIssuesSearch,
  search: { middlewares: [retainSearchParams<IssuesSearch>(["layout", "order", "group"])] },
})

const projectIndex = createRoute({
  getParentRoute: () => project,
  path: "/",
  component: function ProjectIndex() {
    const { projectKey } = useParams({ from: "/$projectKey" })
    return <Navigate to="/$projectKey/issues" params={{ projectKey }} replace />
  },
})
const overview = createRoute({ getParentRoute: () => project, path: "overview", component: Overview })
const issues = createRoute({ getParentRoute: () => project, path: "issues", component: IssuesPage })
const docs = createRoute({ getParentRoute: () => project, path: "docs", component: DocsPage, validateSearch: parseDocsSearch })
// The reader for every kind of document.
const page = createRoute({ getParentRoute: () => project, path: "pages/$slug", component: PageReader, validateSearch: parsePageSearch })
// The Activity tab (CEL-45): the project's change log, `?source=` its filter. A task opens beside it, on
// the same component, so the feed keeps its place and the older pages it loaded.
const activity = createRoute({ getParentRoute: () => project, path: "activity", component: ActivityPage, validateSearch: parseActivitySearch })
const activityTask = createRoute({
  getParentRoute: () => project,
  path: "activity/$number",
  component: ActivityPage,
  validateSearch: (search: SearchParams) => ({ ...parseActivitySearch(search), ...parseTaskSearch(search) }),
  beforeLoad: ({ params }) => {
    if (!/^\d+$/.test(params.number)) notFound({ throw: true })
  },
})
// A project's own settings (CEL-164): its labels.
const projectSettings = createRoute({ getParentRoute: () => project, path: "settings", component: ProjectSettings })
// The same component as `issues`, so opening a task keeps the page mounted. `?view=full` shows the task as a full page.
const task = createRoute({
  getParentRoute: () => project,
  path: "$number",
  component: IssuesPage,
  validateSearch: parseTaskSearch,
  // Only numbers are tasks; anything else here (`/CEL/demo.mp4`) is an address with nothing at it.
  beforeLoad: ({ params }) => {
    if (!/^\d+$/.test(params.number)) notFound({ throw: true })
  },
})

// The Milestones page (CEL-132), one milestone's page (`none`: the open tasks without one), and that page
// with a task open beside it: one component for both, so opening a task keeps the page as it was.
const milestones = createRoute({ getParentRoute: () => project, path: "milestones", component: MilestonesPage })
const milestone = createRoute({ getParentRoute: () => project, path: "milestones/$milestoneId", component: MilestonePage })
const milestoneTask = createRoute({
  getParentRoute: () => project,
  path: "milestones/$milestoneId/$number",
  component: MilestonePage,
  validateSearch: parseTaskSearch,
  beforeLoad: ({ params }) => {
    if (!/^\d+$/.test(params.number)) notFound({ throw: true })
  },
})

const routeTree = root.addChildren([home, settings, builds, releases, release, chat, chatThread, project.addChildren([projectIndex, overview, issues, milestones, milestone, milestoneTask, docs, page, activity, activityTask, projectSettings, task])])

// An address no route matches shows a Not found screen with a way back, in the layout around it.
export const router = createRouter({ routeTree, defaultPreload: false, defaultNotFoundComponent: RouteNotFound })

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
