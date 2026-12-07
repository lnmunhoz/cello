import { documentBySlug } from "@cello/client/sync/documents"
import { projectByKey, taskByKey } from "@cello/client/sync/selectors"
import { ProjectDot, widthTrack, withSibling } from "@cello/ui"
import { Outlet, useMatch, useParams, useSearch } from "@tanstack/react-router"
import { useContext, type ReactNode } from "react"
import { parseActivitySearch } from "../activity/source.ts"
import { ChatPanelContext } from "../app/AppShell.tsx"
import { Breadcrumb, type Crumb } from "../app/Breadcrumb.tsx"
import { Centered } from "../app/Home.tsx"
import { NotFound } from "../app/NotFound.tsx"
import { TabLink } from "../components/TabLink.tsx"
import { DisplayOptions } from "../issues/DisplayOptions.tsx"
import { isEmbed } from "../lib/embed.ts"
import { useBoard, useWorkspaceId } from "../lib/hooks.ts"
import { ChatPanel } from "../chat/ChatPanel.tsx"
import { FloatingChat } from "../chat/FloatingChat.tsx"
import { CHAT_WIDTH, CHAT_WIDTH_KEY, useChatSide } from "../chat/panelState.ts"
import { useStoredWidth } from "../lib/useStoredWidth.ts"
import { TaskPanel, useTaskPlacement } from "../task/TaskPanel.tsx"
import { TASK_PANEL_WIDTH, TASK_PANEL_WIDTH_KEY } from "../task/view.ts"
import { projectColumns } from "./columns.ts"

/**
 * A project's pages under its breadcrumb and tabs. An open task docks on the right at full height, from
 * the main area's top edge down like a browser's side panel, so the breadcrumb and the tabs row span
 * only the board or list beside it. Its width is this grid's second column, dragged by the panel's left
 * edge. As a full page, or below 768 px, the task takes the board's place under the tabs instead. It's
 * one grid either way, so the panel stays mounted (drafts, scroll) when it moves. Cello chat's panel (CEL-153) is a
 * full-height column beside the board, on the side you chose: left of it, or between it and the task.
 */
export function ProjectLayout() {
  const { projectKey } = useParams({ from: "/$projectKey" })
  const params = useParams({ strict: false })
  const { slug, milestoneId } = params
  // Only a number is a task; anything else there (`/CEL/demo.mp4`) is the router's Not found.
  const number = params.number !== undefined && /^\d+$/.test(params.number) ? params.number : undefined
  const board = useBoard()
  const workspaceId = useWorkspaceId()
  const search = useSearch({ strict: false })
  const embed = isEmbed(search)
  // A task opened from a milestone's page (CEL-132) or the Activity tab (CEL-45) opens beside that page, not the Issues tab.
  const onActivity = useMatch({ from: "/$projectKey/activity/$number", shouldThrow: false }) !== undefined
  const taskOnIssues = number !== undefined && milestoneId === undefined && !onActivity
  const onIssues = useMatch({ from: "/$projectKey/issues", shouldThrow: false }) !== undefined || taskOnIssues
  const placement = useTaskPlacement(number !== undefined)
  const [width, resize] = useStoredWidth(TASK_PANEL_WIDTH_KEY, TASK_PANEL_WIDTH)
  const chatSlot = useContext(ChatPanelContext)
  const chatSide = useChatSide()
  const [chatWidth, resizeChat] = useStoredWidth(CHAT_WIDTH_KEY, CHAT_WIDTH)
  if (!board) return <Centered>Loading…</Centered>
  const project = projectByKey(board, projectKey)
  if (!project) return <NotFound title={`No project with the key ${projectKey.toUpperCase()}`} />

  const docked = placement === "side"
  // Floating (Settings → Labs, CEL-252), the chat is no column: it lies over the board's cell instead.
  const chatFloats = chatSlot.floating && chatSlot.available && !embed
  const chatShown = chatSlot.shown && !chatSlot.floating && !embed
  const columns = projectColumns({ chat: chatShown ? chatSide : null, taskDocked: docked })
  // Both panels are columns of this grid, whose width their limits are of: the chat leaves the board and a docked
  // task's minimum, and the task leaves the board and the chat as wide as it is.
  const chatRule = withSibling(CHAT_WIDTH, docked ? TASK_PANEL_WIDTH.min : 0)
  const taskRule = withSibling(TASK_PANEL_WIDTH, chatShown ? chatWidth : 0)
  // The breadcrumb and the tabs fill the first two rows of the board's column; the page is the third.
  const grid = (header: ReactNode) => (
    <div
      className="grid min-h-0 flex-1 grid-cols-(--columns) grid-rows-[auto_auto_minmax(0,1fr)] md:grid-cols-(--columns-wide)"
      style={{
        "--columns": columns.narrow,
        "--columns-wide": columns.wide,
        "--board-column": columns.board,
        "--task-column": columns.task,
        "--chat-column": columns.chat,
        "--chat-column-wide": columns.chatWide,
        ...(chatShown ? { "--chat-panel-width": widthTrack(chatWidth, chatRule) } : {}),
        ...(docked ? { "--task-panel-width": widthTrack(width, taskRule) } : {}),
      }}
    >
      {header ? <div className="col-start-(--board-column) row-span-2 row-start-1 flex min-w-0 flex-col">{header}</div> : null}
      <div data-project-page="" className="col-start-(--board-column) row-start-3 flex min-h-0 min-w-0 flex-col">
        <Outlet />
      </div>
      {chatFloats ? (
        <FloatingChat
          routeProjectKey={projectKey}
          open={chatSlot.shown}
          slideIn={chatSlot.slideIn}
          onSlid={chatSlot.onSlid}
          onOpen={chatSlot.onOpen}
          onClose={chatSlot.onClose}
        />
      ) : null}
      {chatShown ? (
        <ChatPanel
          routeProjectKey={projectKey}
          side={chatSide}
          width={chatWidth}
          rule={chatRule}
          onResize={resizeChat}
          slideIn={chatSlot.slideIn}
          onSlid={chatSlot.onSlid}
          onClose={chatSlot.onClose}
        />
      ) : null}
      {number !== undefined ? <TaskPanel board={board} project={project} number={Number(number)} width={width} rule={taskRule} onResize={resize} /> : null}
    </div>
  )
  // In a panel the route shows on its own, without the breadcrumb and the tabs.
  if (embed) return grid(null)

  const task = number ? taskByKey(board, project.key, Number(number)) : undefined
  const document = slug ? documentBySlug(board, project.id, slug) : undefined
  const workspace = workspaceId ? board.workspaces[workspaceId] : undefined

  const milestone = milestoneId && milestoneId !== "none" ? board.milestones[milestoneId] : undefined
  const milestoneCrumbs: Crumb[] = milestoneId
    ? [
      { label: "Milestones", link: { to: "/$projectKey/milestones", params: { projectKey: project.key } } },
      { label: milestoneId === "none" ? "No milestone" : (milestone?.name ?? "Milestone"), link: { to: "/$projectKey/milestones/$milestoneId", params: { projectKey: project.key, milestoneId } } },
    ]
    : []
  // Back to the Activity tab from a task beside it keeps its filter, from the breadcrumb or the tab.
  const activitySearch = onActivity ? parseActivitySearch(search) : {}
  const activityCrumbs: Crumb[] = onActivity ? [{ label: "Activity", link: { to: "/$projectKey/activity", params: { projectKey: project.key }, search: activitySearch } }] : []
  const last: Crumb[] = task
    ? [...milestoneCrumbs, ...activityCrumbs, { label: <span><span className="text-muted">{task.key}</span> {task.title}</span> }]
    : milestoneId
    ? milestoneCrumbs
    : slug
    ? [{ label: "Docs", link: { to: "/$projectKey/docs", params: { projectKey: project.key } } }, { label: document?.title ?? slug }]
    : []

  return grid(
    <>
      <Breadcrumb
        crumbs={[
          { label: workspace?.name ?? "Workspace" },
          {
            label: (
              <span className="flex items-center gap-2">
                <ProjectDot color={project.color} />
                {project.name}
              </span>
            ),
            link: { to: "/$projectKey/issues", params: { projectKey: project.key } },
          },
          ...last,
        ]}
      />
      {/* In a narrow window the tabs scroll sideways here instead of overflowing the main panel; Display stays whole. */}
      <div className="flex h-11 shrink-0 items-center gap-2 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        <TabLink to="/$projectKey/overview" params={{ projectKey: project.key }}>
          Overview
        </TabLink>
        <TabLink to="/$projectKey/issues" params={{ projectKey: project.key }} forceActive={taskOnIssues}>
          Issues
        </TabLink>
        <TabLink to="/$projectKey/milestones" params={{ projectKey: project.key }}>
          Milestones
        </TabLink>
        <TabLink to="/$projectKey/docs" params={{ projectKey: project.key }} forceActive={slug !== undefined}>
          Docs
        </TabLink>
        <TabLink to="/$projectKey/activity" params={{ projectKey: project.key }} search={activitySearch}>
          Activity
        </TabLink>
        <TabLink to="/$projectKey/settings" params={{ projectKey: project.key }}>
          Settings
        </TabLink>
        </div>
        {onIssues ? (
          <span className="shrink-0">
            <DisplayOptions />
          </span>
        ) : null}
      </div>
    </>,
  )
}
