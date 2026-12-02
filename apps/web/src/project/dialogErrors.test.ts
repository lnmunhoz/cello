// The project and milestone dialogs show a failed create under their field, so the command must not toast it too.
import { CelloClient } from "@cello/client/client"
import type { BoardState } from "@cello/client/sync/applyEvents"
import { type CommandError, describeCause } from "@cello/client/commands/describeError"
import { Invalid, KeyTaken } from "@cello/contract/errors"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import * as Atom from "effect/reactivity/Atom"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import type * as AtomReact from "@effect/atom-react"
import type * as Router from "@tanstack/react-router"
import { createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { MilestoneDialog } from "../milestones/MilestoneDialog.tsx"
import { NewProjectDialog } from "./NewProjectDialog.tsx"

const seen = vi.hoisted(() => ({ toasts: [] as string[], ran: [] as unknown[] }))

// The app's atoms, over a server that refuses every create; a toast lands in `seen.toasts`.
vi.mock("../lib/cello.ts", async () => {
  const { makeCelloAtoms } = await import("@cello/client/atoms")
  const refuse = (error: unknown) => () => Effect.fail(error)
  const fake = {
    "snapshot.get": () => Effect.never,
    "events.subscribe": () => Stream.never,
    "project.create": refuse(new KeyTaken({ key: "CEL", projectName: "Cello" })),
    "milestone.create": refuse(new Invalid({ field: "name", reason: "M4 is taken" })),
    "task.setMilestone": refuse(new Invalid({ field: "milestoneId", reason: "M4 is closed" })),
    "milestone.update": refuse(new Invalid({ field: "name", reason: "M5 is taken" })),
  } as unknown as CelloClient["Service"]
  return makeCelloAtoms(Atom.runtime(Layer.succeed(CelloClient, fake)), { onError: (message) => seen.toasts.push(message) })
})
// Each command atom a dialog runs, in the order it asks for them.
vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof AtomReact>()),
  useAtomSet: (atom: unknown) => {
    seen.ran.push(atom)
    return () => undefined
  },
}))
vi.mock("@tanstack/react-router", async (original) => ({ ...(await original<typeof Router>()), useNavigate: () => () => undefined }))

const board: BoardState = { seq: 1, actors: {}, workspaces: {}, projects: {}, statuses: {}, labels: {}, tasks: {}, documents: {}, milestones: {} }

type Command = Atom.Writable<AsyncResult.AsyncResult<unknown, CommandError>, unknown>

/** The command atoms `dialog` runs. A closed dialog still asks for them. */
const commandsOf = (dialog: ReactElement) => {
  seen.ran.length = 0
  renderToStaticMarkup(dialog)
  return [...seen.ran] as ReadonlyArray<Command>
}

/** The sentence the dialog shows under its field when `command` fails with `args`. */
const inlineMessage = async (command: Command, args: unknown) => {
  const registry = AtomRegistry.make()
  registry.mount(command)
  registry.set(command, args)
  const exit = await Effect.runPromiseExit(AtomRegistry.getResult(registry, command, { suspendOnWaiting: true }))
  return Exit.isFailure(exit) ? describeCause(exit.cause) : null
}

beforeEach(() => {
  seen.toasts.length = 0
})

describe("a failed create in a dialog", () => {
  it("shows one message under the project's key and no toast", async () => {
    const [create] = commandsOf(createElement(NewProjectDialog, { open: false, onOpenChange: () => undefined, workspaceId: "w1" }))
    expect(await inlineMessage(create!, { workspaceId: "w1", name: "Cello", key: "CEL" })).toBe("CEL is used by Cello")
    expect(seen.toasts).toEqual([])
  })

  it("shows one message under the milestone's name and no toast, for a new one, a task's and an edit", async () => {
    const [create, assign, update] = commandsOf(createElement(MilestoneDialog, { open: false, onOpenChange: () => undefined, board, mode: { kind: "create", projectId: "p1" } }))
    expect(await inlineMessage(create!, { projectId: "p1", name: "M4" })).toBe("M4 is taken")
    expect(await inlineMessage(assign!, { id: "t1", milestoneId: "m4" })).toBe("M4 is closed")
    expect(await inlineMessage(update!, { id: "m5", name: "M5" })).toBe("M5 is taken")
    expect(seen.toasts).toEqual([])
  })
})
