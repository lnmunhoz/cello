// The `cello` command tree. Each command parses its arguments, makes one RPC call (two when it must
// first turn a task key or a status name into an id, or mark what it shows read), and prints short
// text, or JSON with --json.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as BunSocket from "@effect/platform-bun/BunSocket"
import { CelloClient, makeClientLayer, newCommandId } from "@cello/client/client"
import type { HistoryNames } from "@cello/client/history"
import type { Backup } from "@cello/contract/backups"
import {
  type Actor,
  type DocumentKind,
  type Label,
  LABEL_GROUPS,
  type LabelGroup,
  type Milestone,
  type Priority,
  type Project,
  type ProjectRef,
  type Status,
  type Task,
} from "@cello/contract/entities"
import type { ProfileWrite } from "@cello/contract/rpcs"
import { BACKUPS_DIR } from "@cello/server/backup/BackupService"
import { isAlive } from "@cello/server/process/isAlive"
import { BackupFailed, backupOffline, listBackups, reasonOf, restore } from "@cello/server/backup/offline"
import { ACCEPTED } from "@cello/text/attachment"
import { celloOpenLink } from "@cello/release/celloLink"
import { pagePath } from "@cello/text/document"
import { formatBytes } from "@cello/text/bytes"
import { cleanReaction, groupReactions } from "@cello/domain/reaction"
import { colorFromSeed } from "@cello/domain/color"
import { type Detection, detectRepo } from "@cello/host/detect"
import { findMilestone, progressText } from "@cello/domain/milestone"
import { missingFields } from "@cello/domain/testingProfile"
import { shortCommit } from "@cello/release/build"
import { APP_VERSION } from "@cello/release/version"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import { addAgentsSection, agentsFile, type AgentsResult } from "./agentsMd.ts"
import { staleAgentsSection } from "./agentsStale.ts"
import { buildsText } from "./builds.ts"
import { commentScreenshots, commentStart, commentText, type ScreenshotFile } from "./comments.ts"
import { CliEnv, dataDirOf, flavorOf, portOf } from "./env.ts"
import { CliFailure, explain } from "./errors.ts"
import { editFields, priorityOf } from "./edit.ts"
import { ago, andList, author, columns, eventCells, localTime, type Names, plural } from "./format.ts"
import { GUIDE } from "./guide.ts"
import { type Env, identityHeaders } from "./identity.ts"
import { groupWord, labelArgs, labelListText, labelNames, parseChanges, parseGroup, resolveChanges } from "./labels.ts"
import { contextMilestones, milestoneHeader, milestoneLine, milestoneListText, parseDue } from "./milestones.ts"
import { openTarget } from "./open.ts"
import { pageFiles } from "./pageFiles.ts"
import { contextProfileLines, profileLines, readinessLines, wroteLines } from "./profile.ts"
import { machineFacts, readRepoFacts } from "./repoFacts.ts"
import { relatedText } from "./related.ts"
import { kindsOf, searchText } from "./search.ts"
import { checkoutRootFor, repoRootFor } from "./repo.ts"
import { installService, restartService, serviceStatus, uninstallService } from "./launchd.ts"
import { installText, restartedText, statusText } from "./service.ts"
import { start } from "./start.ts"

export { CliEnv } from "./env.ts"

export const VERSION = APP_VERSION

/** What `cello --version` prints: "0.2.0 (build c602f25)", "(build dev)" when the commit is unknown. */
const versionText = (build: CliEnv["Service"]["build"]) => build ? `${VERSION} (build ${shortCommit(build.commit)})` : VERSION

// ── running a call ──────────────────────────────────────────────────────────────────────────────

/**
 * Runs `use` with a client connected as this environment's caller;
 * any failure becomes a CliFailure. `whenDown` runs instead when no server answers on CELLO_PORT;
 * without it, that's a failure too.
 */
const withClient = <A, E, B = never>(
  use: (client: CelloClient["Service"]) => Effect.Effect<A, E | CliFailure, CelloClient>,
  options: { readonly whenDown?: Effect.Effect<B, unknown, CliEnv> } = {},
) =>
  Effect.gen(function* () {
    const { env, now } = yield* CliEnv
    const port = portOf(env)
    const socket = BunSocket.layerWebSocket(`ws://127.0.0.1:${port}/rpc`)
    const headers = identityHeaders(env)
    return yield* Effect.flatMap(Effect.service(CelloClient), use).pipe(
      Effect.provide(makeClientLayer(socket, headers)),
      Effect.catch((error): Effect.Effect<A | B, unknown, CliEnv> =>
        options.whenDown !== undefined && Predicate.isTagged(error, "RpcClientError") ? options.whenDown : Effect.fail(error)),
      Effect.mapError((error) => error instanceof CliFailure ? error : new CliFailure({ message: explain(error, { port, now: now() }) })),
    )
  })

/** The project a command is about: --project, else the repository the working folder is in. */
const projectRef = (project: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(project)) return { key: project.value } satisfies ProjectRef
    const repoPath = repoRootFor((yield* CliEnv).cwd)
    if (repoPath === null) {
      return yield* new CliFailure({
        message: "This folder isn't in a git repository, so Cello can't tell the project. Pass --project KEY.",
      })
    }
    return { repoPath } satisfies ProjectRef
  })

/** Text from an argument, or markdown from `--body-file` (`-` is stdin). */
const bodyText = (inline: Option.Option<string>, bodyFile: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(bodyFile)) {
      const { readStdin } = yield* CliEnv
      return yield* Effect.promise(() => bodyFile.value === "-" ? readStdin() : Bun.file(bodyFile.value).text())
    }
    return Option.getOrUndefined(inline)
  })

const print = (text: string) => Console.log(text)
const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2))

const KIND_LISTS = { status: "Statuses", label: "Labels", workspace: "Workspaces" } as const

/** One id from a list by name, ignoring case, or a failure listing the real names. */
const byName = <T extends { readonly id: string; readonly name: string }>(kind: keyof typeof KIND_LISTS, rows: ReadonlyArray<T>, name: string) => {
  const found = rows.find((row) => row.name.trim().toLowerCase() === name.trim().toLowerCase())
  return found
    ? Effect.succeed(found)
    : Effect.fail(new CliFailure({ message: `No ${kind} named "${name}". ${KIND_LISTS[kind]}: ${rows.map((r) => r.name).join(", ") || "none yet"}.` }))
}

const PRIORITY_NAMES = ["None", "Urgent", "High", "Medium", "Low"]

// ── formatting ──────────────────────────────────────────────────────────────────────────────────

const statusName = (names: Names, id: string) => names.statuses.find((s) => s.id === id)?.name ?? "?"

const taskRows = (names: Names, tasks: ReadonlyArray<Task>) => columns(tasks.map((t) => [t.key, statusName(names, t.statusId), t.title]))

const taskLine = (names: Names, task: Task) => `${task.key}  ${statusName(names, task.statusId)}  ${task.title}`

// ── commands ────────────────────────────────────────────────────────────────────────────────────

const json = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON for scripts."))
const project = Flag.String("project").pipe(Flag.optional, Flag.withDescription("Project key, instead of the working folder's."))
const key = Argument.String("key").pipe(Argument.withDescription("A task key, e.g. CEL-3."))

const context = Command.make("context", { project, json }, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const ctx = yield* withClient((client) => client["context"]({ project: ref }))
    if (input.json) return yield* printJson(ctx)
    const { cwd, now: clock } = yield* CliEnv
    const now = clock()
    // The repo's "Tracking work in Cello" section, when this folder is the project's repo and a newer cello's text differs (CEL-214).
    const checkout = ctx.project.repoPath !== null && repoRootFor(cwd) === ctx.project.repoPath ? checkoutRootFor(cwd) : null
    const stale = checkout === null ? null : staleAgentsSection(checkout, GUIDE, ctx.project.key)
    const visible = ctx.statuses.filter((s) => !s.hidden).map((s) => s.name)
    const hidden = ctx.statuses.filter((s) => s.hidden).map((s) => s.name)
    const lines = [
      `Project   ${ctx.project.key} · ${ctx.project.name}${ctx.project.repoPath ? ` · ${ctx.project.repoPath}` : ""}`,
      `You       ${ctx.actor.kind === "human" ? `${ctx.actor.name} (human)` : ctx.actor.name}`,
      `Statuses  ${visible.join(" · ")}${hidden.length ? ` (hidden: ${hidden.join(", ")})` : ""}`,
      `Labels    ${ctx.labels.map((l) => l.name).join(" · ") || "none yet"}`,
      `Milestones  ${contextMilestones(ctx.openMilestones ?? [], ctx.milestones.length)}`,
      ...(ctx.profile ? contextProfileLines(ctx.profile) : []),
      ...(stale === null
        ? []
        : [`${path.basename(stale).padEnd(10)}its "Tracking work in Cello" section is older than this cello's: run \`cello init --agents-md\` to bring it up to date`]),
    ]
    lines.push("", "Recent activity")
    const names = historyNamesOf(ctx)
    lines.push(...columns(ctx.recent.map(({ event, taskKey }) => {
      const [when, text] = eventCells(event, now, names)
      return [when, taskKey ?? "", text]
    })).map((l) => `  ${l}`))
    if (ctx.recent.length === 0) lines.push("  none yet")
    yield* print(lines.join("\n"))
  })).pipe(Command.withDescription(
    "Start here: the project, its statuses, labels and open milestones, who you are (the tool you run it from) and recent activity, each change with where it came from. " +
      "When this folder is the project's repo and the \"Tracking work in Cello\" section in its AGENTS.md (or CLAUDE.md) is older than this cello's, " +
      "it says so in one line: `cello init --agents-md` brings it up to date. It only reads the file.",
  ))

/** Lines indented by two spaces; blank lines stay blank. */
const indent = (lines: ReadonlyArray<string>) => lines.map((l) => (l === "" ? l : `  ${l}`))

/** Lookup tables for describeEvent: statuses, labels, milestones and actors (sources, CEL-232) by id. */
const historyNamesOf = (names: {
  readonly statuses: ReadonlyArray<Status>
  readonly labels: ReadonlyArray<{ id: string; name: string }>
  readonly milestones?: ReadonlyArray<Milestone>
  readonly actors: ReadonlyArray<Actor>
}): HistoryNames => ({
  statuses: Object.fromEntries(names.statuses.map((s) => [s.id, s])),
  labels: Object.fromEntries(names.labels.map((l) => [l.id, l])) as never,
  milestones: Object.fromEntries((names.milestones ?? []).map((m) => [m.id, m])),
  actors: Object.fromEntries(names.actors.map((a) => [a.id, a])),
})

const list = Command.make("list", {
  project,
  json,
  status: Flag.String("status").pipe(Flag.optional, Flag.withDescription("Only this status, by name (e.g. Backlog, Done). Without it: Todo and In Progress.")),
  label: Flag.String("label").pipe(Flag.optional, Flag.withDescription("Only tasks with this label.")),
  milestone: Flag.String("milestone").pipe(Flag.optional, Flag.withDescription("Only tasks in this milestone, by name; none for tasks without one.")),
}, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const result = yield* withClient((client) =>
      client["task.list"]({
        project: ref,
        ...(Option.isSome(input.status) ? { status: input.status.value } : {}),
        ...(Option.isSome(input.label) ? { label: input.label.value } : {}),
        ...(Option.isSome(input.milestone) ? { milestone: input.milestone.value } : {}),
      })
    )
    if (input.json) return yield* printJson(result)
    if (result.tasks.length === 0) {
      const which = Option.isSome(input.status) ? `${input.status.value} tasks` : "open tasks"
      const named = Option.isSome(input.milestone)
        ? findMilestone(result.milestones, input.milestone.value, { projectKey: result.project.key, allowNone: true })
        : undefined
      const inMilestone = named === undefined || !("found" in named) ? "" : named.found === null ? " without a milestone" : ` in milestone ${named.found.name}`
      return yield* print(`No ${which}${inMilestone} in ${result.project.key}.`)
    }
    yield* print(taskRows(result, result.tasks).join("\n"))
  })).pipe(Command.withDescription("Tasks in the current project: Todo and In Progress unless --status picks another."))

const get = Command.make("get", { key, json }, (input) =>
  Effect.gen(function* () {
    const detail = yield* withClient((client) => client["task.get"]({ key: input.key }))
    if (input.json) return yield* printJson(detail)
    const now = (yield* CliEnv).now()
    const { task } = detail
    const labels = labelNames(task, detail.labels)
    const milestone = detail.milestones.find((m) => m.id === task.milestoneId)
    const changed = task.updatedByActorId === null ? null : author(detail.actors, task.updatedByActorId)
    const lines = [
      `${task.key}  ${task.title}`,
      `Status: ${statusName(detail, task.statusId)} · Priority: ${PRIORITY_NAMES[task.priority]}` +
      `${labels.length ? ` · Labels: ${labels.join(", ")}` : ""}${milestone ? ` · Milestone: ${milestone.name}` : ""}`,
      `Created by ${author(detail.actors, task.createdByActorId)}, ${ago(task.createdAt, now)}`,
      ...(changed && task.version > 1 ? [`Last changed by ${changed}, ${ago(task.updatedAt, now)}`] : []),
    ]
    if (task.description.trim()) lines.push("", task.description.trim())
    if (detail.documents.length) {
      const { env } = yield* CliEnv
      lines.push("", `Pages (${detail.documents.length})`)
      for (const d of detail.documents) {
        const url = d.projectId === detail.project.id ? `  ${pageUrl(env, detail.project.key, d.slug)}` : ""
        lines.push(`  ${d.title} (${d.kind}, version ${d.version})${url}`)
      }
    }
    if (detail.comments.length) {
      lines.push("", `Comments (${detail.comments.length})`)
      // Screenshots in comments (CEL-73) are saved to temp files, so the agent can open them.
      const files = yield* saveScreenshots(detail.comments.flatMap(commentScreenshots))
      for (const c of detail.comments) {
        // The id is what `cello task react` takes (CEL-77).
        lines.push(`  ${author(detail.actors, c.actorId)} · ${ago(c.createdAt, now)} · id ${c.id}`)
        lines.push(...commentText(c, files).split("\n").map((l) => `    ${l}`))
        const chips = groupReactions(c.reactions ?? [], () => false)
        if (chips.length) {
          lines.push(`    Reactions: ${chips.map((chip) => `${chip.emoji} ${chip.reactions.map((r) => author(detail.actors, r.actorId)).join(", ")}`).join(" · ")}`)
        }
      }
    }
    lines.push("", "History")
    const historyNames = historyNamesOf(detail)
    lines.push(...columns(detail.history.map((e) => eventCells(e, now, historyNames))).map((l) => `  ${l}`))
    yield* print(lines.join("\n"))
  })).pipe(Command.withDescription("One task in full: description, labels, milestone, pages, comments, and its history, each change with where it came from."))

const create = Command.make("create", {
  title: Argument.String("title").pipe(Argument.withDescription("The task's title, in quotes.")),
  project,
  json,
  description: Flag.String("description").pipe(Flag.optional, Flag.withDescription("The description, in markdown.")),
  bodyFile: Flag.String("body-file").pipe(Flag.optional, Flag.withDescription("Read the description from a file; - is stdin.")),
  status: Flag.String("status").pipe(
    Flag.optional,
    Flag.withDescription("Status by name. Default: the first visible one (Todo). Backlog for ideas that still need discussing."),
  ),
  priority: Flag.String("priority").pipe(Flag.optional, Flag.withDescription("urgent, high, medium, low or none.")),
  label: Flag.String("label").pipe(Flag.atLeast(0), Flag.withDescription("A label name; repeat it, or separate names with commas.")),
  milestone: Flag.String("milestone").pipe(Flag.optional, Flag.withDescription("An open milestone of the project, by name (`cello milestone list`); none for no milestone.")),
  parent: Flag.String("parent").pipe(Flag.optional, Flag.withDescription("Parent task key.")),
}, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const description = yield* bodyText(input.description, input.bodyFile)
    const priority = Option.isSome(input.priority) ? priorityOf(input.priority.value) : undefined
    if (typeof priority === "string") return yield* new CliFailure({ message: priority })
    const written = yield* withClient((client) =>
      Effect.gen(function* () {
        const ctx = yield* client["context"]({ project: ref })
        const status = Option.isSome(input.status) ? yield* byName("status", ctx.statuses, input.status.value) : undefined
        const names = input.label.flatMap((value) => value.split(",")).filter((l) => l.trim())
        const labels = yield* Effect.forEach(names, (name) => byName("label", ctx.labels, name))
        const milestone = Option.isSome(input.milestone) ? yield* milestoneOrFail(ctx.milestones, input.milestone.value, ctx.project.key, true) : null
        const parent = Option.isSome(input.parent) ? (yield* client["task.get"]({ key: input.parent.value })).task : undefined
        const result = yield* client["task.create"]({
          commandId: newCommandId(),
          projectId: ctx.project.id,
          title: input.title,
          ...(description === undefined ? {} : { description }),
          ...(status ? { statusId: status.id } : {}),
          ...(priority === undefined ? {} : { priority }),
          ...(labels.length ? { labelIds: labels.map((l) => l.id) } : {}),
          ...(milestone ? { milestoneId: milestone.id } : {}),
          ...(parent ? { parentId: parent.id } : {}),
        })
        return { ...result, names: ctx, milestone }
      })
    )
    const { names, milestone, ...response } = written
    if (input.json) return yield* printJson(response)
    yield* print(`Created ${taskLine(names, response.result)}${milestone ? `  · ${milestone.name}` : ""}`)
  })).pipe(Command.withDescription("Create a task in the current project (Todo unless --status says otherwise)."))

const move = Command.make("move", {
  key,
  status: Argument.String("status").pipe(Argument.withDescription("The status's name, e.g. Todo or Backlog; any case.")),
  json,
}, (input) =>
  Effect.gen(function* () {
    const written = yield* withClient((client) =>
      Effect.gen(function* () {
        const detail = yield* client["task.get"]({ key: input.key })
        const status = yield* byName("status", detail.statuses, input.status)
        const response = yield* client["task.move"]({
          commandId: newCommandId(),
          id: detail.task.id,
          expectedVersion: detail.task.version,
          statusId: status.id,
        })
        return { response, detail }
      })
    )
    if (input.json) return yield* printJson(written.response)
    const { detail, response } = written
    yield* print(`Moved ${response.result.key}  ${statusName(detail, detail.task.statusId)} → ${statusName(detail, response.result.statusId)}`)
  })).pipe(Command.withDescription("Move a task to a status by name."))

const comment = Command.make("comment", {
  key,
  text: Argument.String("text").pipe(Argument.optional, Argument.withDescription("The comment, in quotes; markdown renders on the card.")),
  bodyFile: Flag.String("body-file").pipe(Flag.optional, Flag.withDescription("Read the comment from a file; - is stdin.")),
  attach: Flag.String("attach").pipe(
    Flag.atLeast(0),
    Flag.withDescription("An image (PNG, JPEG, GIF, WebP or AVIF) shown under the comment as a thumbnail; repeatable."),
  ),
  json,
}, (input) =>
  Effect.gen(function* () {
    const body = yield* bodyText(input.text, input.bodyFile)
    if (body === undefined && input.attach.length === 0) {
      return yield* new CliFailure({ message: `Say something: cello task comment ${input.key} "text", or --body-file - for markdown from stdin.` })
    }
    const { cwd } = yield* CliEnv
    const files = input.attach.map((file) => ({ path: path.resolve(cwd, file) }))
    const response = yield* withClient((client) =>
      Effect.gen(function* () {
        const { task } = yield* client["task.get"]({ key: input.key })
        return yield* client["comment.add"]({ commandId: newCommandId(), taskId: task.id, body: body ?? "", ...(files.length ? { files } : {}) })
      })
    )
    if (input.json) return yield* printJson(response)
    const shots = files.length === 0 ? "" : files.length === 1 ? " with 1 image" : ` with ${files.length} images`
    yield* print(`Commented on ${input.key.toUpperCase()}${shots}`)
  })).pipe(Command.withDescription("Add a markdown comment to a task: progress, a question, an answer to the human. --attach adds screenshots."))

const react = Command.make("react", {
  key,
  comment: Argument.String("comment").pipe(
    Argument.withDescription("The comment's id (`cello task get` shows it after each comment's author), or `last` for the human's newest comment on the task."),
  ),
  emoji: Argument.String("emoji").pipe(Argument.withDescription("One emoji, e.g. 👍 ✅ 👀 ❤️ 🎉.")),
  remove: Flag.Boolean("remove").pipe(Flag.withDefault(false), Flag.withDescription("Take your reaction with that emoji back instead.")),
  json,
}, (input) =>
  Effect.gen(function* () {
    const written = yield* withClient((client) =>
      Effect.gen(function* () {
        const detail = yield* client["task.get"]({ key: input.key })
        const { key: taskKey } = detail.task
        const target = input.comment.toLowerCase() === "last"
          ? detail.comments.filter((c) => detail.actors.find((a) => a.id === c.actorId)?.kind === "human").at(-1)
          : detail.comments.find((c) => c.id === input.comment)
        if (target === undefined) {
          const ids = `\`cello task get ${taskKey}\` shows each comment with its id.`
          return yield* new CliFailure({
            message: input.comment.toLowerCase() === "last"
              ? `${humanName(detail.actors)} hasn't commented on ${taskKey} yet. Pass a comment id instead; ${ids}`
              : `No comment ${input.comment} on ${taskKey}. ${ids}`,
          })
        }
        const response = yield* client["comment.react"]({ commandId: newCommandId(), commentId: target.id, emoji: input.emoji, on: !input.remove })
        return { response, detail, target }
      })
    )
    if (input.json) return yield* printJson(written.response)
    const { response, detail, target } = written
    const emoji = cleanReaction(input.emoji)
    const whose = `${author(detail.actors, target.actorId)}'s comment on ${detail.task.key}`
    const changed = response.seq !== null
    yield* print(
      input.remove
        ? changed ? `Took back your ${emoji} on ${whose}` : `No ${emoji} of yours on ${whose}`
        : changed ? `Reacted ${emoji} to ${whose}: "${commentStart(target.body)}"` : `You had already reacted ${emoji} to ${whose}`,
    )
  })).pipe(Command.withDescription(
    "React to a comment with an emoji: a quick answer that needs no words (👍 to the human's \"go ahead\"). Once per emoji; --remove takes it back.",
  ), Command.withExamples([
    { command: "cello task react CEL-3 last 👍", description: "Thumbs up on the human's newest comment" },
    { command: "cello task react CEL-3 01JD2X7Q8M4K5N6P7R8S9T0V1W ✅", description: "A check on one comment, by its id" },
    { command: "cello task react CEL-3 last 👍 --remove", description: "Take the thumbs up back" },
  ]))

const edit = Command.make("edit", {
  key,
  title: Flag.String("title").pipe(Flag.optional, Flag.withDescription("A new title.")),
  description: Flag.String("description").pipe(Flag.optional, Flag.withDescription("A new description, in markdown; replaces the old one.")),
  bodyFile: Flag.String("body-file").pipe(Flag.optional, Flag.withDescription("Read the new description from a file; - is stdin.")),
  priority: Flag.String("priority").pipe(Flag.optional, Flag.withDescription("urgent, high, medium, low or none.")),
  milestone: Flag.String("milestone").pipe(Flag.optional, Flag.withDescription("Put it in this open milestone, by name; none takes it out.")),
  json,
}, (input) =>
  Effect.gen(function* () {
    const fields = editFields(input.key, {
      title: Option.getOrUndefined(input.title),
      description: yield* bodyText(input.description, input.bodyFile),
      priority: Option.getOrUndefined(input.priority),
      milestone: Option.getOrUndefined(input.milestone),
    })
    if (typeof fields === "string") return yield* new CliFailure({ message: fields })
    const written = yield* withClient((client) =>
      Effect.gen(function* () {
        const detail = yield* client["task.get"]({ key: input.key })
        const milestone = Option.isSome(input.milestone)
          ? yield* milestoneOrFail(detail.milestones, input.milestone.value, detail.project.key, true)
          : undefined
        const update = Object.keys(fields).length
          ? yield* client["task.update"]({ commandId: newCommandId(), id: detail.task.id, expectedVersion: detail.task.version, ...fields })
          : null
        const moved = milestone === undefined
          ? null
          : yield* client["task.setMilestone"]({ commandId: newCommandId(), id: detail.task.id, milestoneId: milestone?.id ?? null })
        return { update, moved, milestone }
      })
    )
    const { update, moved, milestone } = written
    // With --milestone it's two writes (task.update, task.setMilestone): the JSON holds both, null for one not sent.
    if (input.json) return yield* printJson(Option.isSome(input.milestone) ? { update, moved } : update)
    const lines: string[] = []
    if (update) lines.push(update.seq === null ? `Nothing to change on ${update.result.key}  ${update.result.title}` : `Edited ${update.result.key}  ${update.result.title}`)
    if (moved) {
      const task = moved.result
      const where = milestone ? `is ${moved.seq === null ? "already " : ""}in ${milestone.name}` : moved.seq === null ? "has no milestone" : "has no milestone now"
      lines.push(`${task.key} ${where}  ${task.title}`)
    }
    yield* print(lines.join("\n"))
  })).pipe(Command.withDescription(
    "Change a task's title, description, priority or milestone; only the flags you give change.",
  ))

/** A milestone of the project by name (`none`: no milestone, where allowed), or a failure with the names and close matches. */
const milestoneOrFail = (milestones: ReadonlyArray<Milestone>, name: string, projectKey: string, allowNone: boolean) => {
  const match = findMilestone(milestones, name, { projectKey, allowNone })
  return "found" in match ? Effect.succeed(match.found) : Effect.fail(new CliFailure({ message: `${match.problem}.` }))
}

// ── screenshots ─────────────────────────────────────────────────────────────────────────────────

/**
 * Saves the screenshots in comments to the temp folder, fetched from the server, since agents never read
 * the data folder directly: `<tmp>/cello-comments/<comment id>/1.png`. Returns attachment id → path; one that can't be fetched is
 * left out (the text then shows its URL path).
 */
const saveScreenshots = (shots: ReadonlyArray<ScreenshotFile>) =>
  Effect.gen(function* () {
    const { env } = yield* CliEnv
    const saved = new Map<string, string>()
    for (const { attachment, file: relative } of shots) {
      const file = path.join(os.tmpdir(), relative)
      const ok = yield* Effect.promise(async () => {
        try {
          const response = await fetch(`http://127.0.0.1:${portOf(env)}/attachments/${attachment.id}`)
          if (!response.ok) return false
          fs.mkdirSync(path.dirname(file), { recursive: true })
          await Bun.write(file, await response.arrayBuffer())
          return true
        } catch {
          return false
        }
      })
      if (ok) saved.set(attachment.id, file)
    }
    return saved as ReadonlyMap<string, string>
  })

const humanName = (actors: ReadonlyArray<Actor>) => actors.find((a) => a.kind === "human")?.name ?? "the human"

// ── labels ──────────────────────────────────────────────────────────────────────────────────────

const taskLabel = Command.make("label", {
  key,
  changes: Argument.String("changes").pipe(
    Argument.variadic(),
    Argument.withDescription("+name adds a label, -name removes one; as many as you like, e.g. +board +cli -ui. Names match in any case."),
  ),
  json,
}, (input) =>
  Effect.gen(function* () {
    const changes = parseChanges(input.changes)
    if (typeof changes === "string") return yield* new CliFailure({ message: changes })
    const written = yield* withClient((client) =>
      Effect.gen(function* () {
        const detail = yield* client["task.get"]({ key: input.key })
        const labels = resolveChanges(changes, detail.labels)
        if (typeof labels === "string") return yield* new CliFailure({ message: labels })
        const response = yield* client["task.setLabels"]({
          commandId: newCommandId(),
          id: detail.task.id,
          add: labels.add.map((l) => l.id),
          remove: labels.remove.map((l) => l.id),
        })
        return { response, detail }
      })
    )
    if (input.json) return yield* printJson(written.response)
    const { response, detail } = written
    const task = response.result
    const now = labelNames(task, detail.labels)
    if (response.seq === null) {
      return yield* print(now.length ? `${task.key} already has these labels: ${now.join(", ")}` : `${task.key} already has no labels`)
    }
    const added = labelNames({ labelIds: task.labelIds.filter((id) => !detail.task.labelIds.includes(id)) }, detail.labels)
    const removed = labelNames({ labelIds: detail.task.labelIds.filter((id) => !task.labelIds.includes(id)) }, detail.labels)
    const what = [...(added.length ? [`added ${andList(added)}`] : []), ...(removed.length ? [`removed ${andList(removed)}`] : [])]
    yield* print(`${task.key} labels: ${now.join(", ") || "none"} (${what.join("; ")})`)
  })).pipe(Command.withDescription(
    "Add and remove a task's labels by name in one change: `cello task label CEL-12 +board -ui`. Unknown names are refused with close matches; nothing is created.",
  ))

const labelName = Argument.String("name").pipe(Argument.withDescription("The label's name; any case."))
const colorFlag = Flag.String("color").pipe(Flag.optional, Flag.withDescription("A colour like \"#3B82F6\" (quoted, so the shell keeps the #)."))

/** The project's labels with counts, and one of them by name (any case, archived ones too), or a failure listing them. */
const labelNamed = (client: CelloClient["Service"], ref: ProjectRef, name: string) =>
  Effect.gen(function* () {
    const list = yield* client["label.list"]({ project: ref })
    const found = list.labels.find((l) => l.label.name.toLowerCase() === name.trim().toLowerCase())
    if (found) return { list, found }
    const names = list.labels.map((l) => l.label.name).join(", ") || "none yet"
    return yield* new CliFailure({ message: `No label named "${name}". Labels: ${names}. \`cello label list\` shows them all.` })
  })

/** A taken name or a bad colour explained, with what to do; other failures pass through. */
const labelInvalid = <A, R>(effect: Effect.Effect<A, unknown, R>) =>
  Effect.catchIf(
    effect,
    (e): e is { readonly _tag: "Invalid"; readonly field: string; readonly reason: string } => Predicate.isTagged(e, "Invalid"),
    (e) => Effect.fail(new CliFailure({
      message: e.field === "color"
        ? "--color must be a colour like #3B82F6."
        : `${e.reason.charAt(0).toUpperCase()}${e.reason.slice(1)}. Nothing was changed; \`cello label list\` shows every label, archived ones too.`,
    })),
  )

const labelList = Command.make("list", { project, json }, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const list = yield* withClient((client) => client["label.list"]({ project: ref }))
    if (input.json) return yield* printJson(list)
    yield* print(labelListText(list))
  })).pipe(Command.withDescription(
    "The project's labels: each one's colour and how many of its tasks carry it, under its group, then the archived ones. Other projects' labels aren't listed.",
  ))

const groupFlag = Flag.String("group").pipe(
  Flag.optional,
  Flag.withDescription(`What the label says about a task: ${LABEL_GROUPS.join(", ")} (none is shown as Other; "other" works too). The Issues tab's filter groups labels by it.`),
)

/** `--group`, read; an unknown name fails before anything is sent. */
const readGroup = (value: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isNone(value)) return undefined
    const group = parseGroup(value.value)
    if (!LABEL_GROUPS.includes(group as LabelGroup)) return yield* new CliFailure({ message: group })
    return group as LabelGroup
  })

/** "Created label bug  #EF4444  Kind": the group shows when it was asked for or isn't none. */
const labelLine = (label: Label, groupAsked: boolean) =>
  `${label.name}  ${label.color}${groupAsked || label.group !== "none" ? `  ${groupWord(label.group)}` : ""}`

const labelCreate = Command.make("create", {
  name: labelName,
  color: Flag.String("color").pipe(Flag.optional, Flag.withDescription("A colour like \"#3B82F6\" (quoted, so the shell keeps the #). Default: one picked from the name.")),
  group: groupFlag,
  project,
  json,
}, (input) =>
  Effect.gen(function* () {
    const group = yield* readGroup(input.group)
    const ref = yield* projectRef(input.project)
    const response = yield* withClient((client) =>
      Effect.gen(function* () {
        const { project: target } = yield* client["label.list"]({ project: ref })
        return yield* labelInvalid(client["label.create"]({
          commandId: newCommandId(),
          projectId: target.id,
          name: input.name,
          color: Option.getOrElse(input.color, () => colorFromSeed(input.name.trim().toLowerCase())),
          ...(group === undefined ? {} : { group }),
        }))
      })
    )
    if (input.json) return yield* printJson(response)
    yield* print(`Created label ${labelLine(response.result, group !== undefined)}`)
  })).pipe(Command.withDescription(
    "Make a label in the project (each project has its own labels). A name already taken in the project, in any case and by archived labels too, is refused; another project may use the same name.",
  ))

const labelUpdate = Command.make("update", {
  name: labelName,
  color: colorFlag,
  rename: Flag.String("name").pipe(Flag.optional, Flag.withDescription("A new name for the label.")),
  group: groupFlag,
  project,
  json,
}, (input) =>
  Effect.gen(function* () {
    if (Option.isNone(input.color) && Option.isNone(input.rename) && Option.isNone(input.group)) {
      return yield* new CliFailure({ message: "Say what to change: --color #3B82F6, --name new-name, --group area, or several." })
    }
    const group = yield* readGroup(input.group)
    const ref = yield* projectRef(input.project)
    const response = yield* withClient((client) =>
      Effect.gen(function* () {
        const { found } = yield* labelNamed(client, ref, input.name)
        return yield* labelInvalid(client["label.update"]({
          commandId: newCommandId(),
          id: found.label.id,
          ...(Option.isSome(input.color) ? { color: input.color.value } : {}),
          ...(Option.isSome(input.rename) ? { name: input.rename.value } : {}),
          ...(group === undefined ? {} : { group }),
        }))
      })
    )
    if (input.json) return yield* printJson(response)
    const label = response.result
    if (response.seq !== null) return yield* print(`Updated label ${labelLine(label, group !== undefined)}`)
    const already = [
      ...(Option.isSome(input.color) || group === undefined ? [label.color] : []),
      ...(group === undefined ? [] : [`in ${groupWord(group)}`]),
    ]
    yield* print(`Label ${label.name} is already ${already.join(", ")}.`)
  })).pipe(Command.withDescription("Recolour, rename or regroup a label. Every task carrying it shows the change."))

const labelArchive = Command.make("archive", { name: labelName, project, json }, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const written = yield* withClient((client) =>
      Effect.gen(function* () {
        const { list, found } = yield* labelNamed(client, ref, input.name)
        const response = yield* client["label.archive"]({ commandId: newCommandId(), id: found.label.id })
        return { response, found, key: list.project.key }
      })
    )
    if (input.json) return yield* printJson(written.response)
    const { response, found, key: projectKey } = written
    if (response.seq === null) return yield* print(`Label ${response.result.name} was already archived.`)
    const one = found.tasks === 1
    const where = found.tasks
      ? ` It no longer shows on the ${plural(found.tasks, "task")} in ${projectKey} that ${one ? "carries" : "carry"} it (${one ? "the task keeps" : "they keep"} the link underneath),`
      : " No task carries it. It"
    yield* print(`Archived label ${response.result.name}.${where} can't be added to tasks, and its name stays taken.`)
  })).pipe(Command.withDescription(
    "Archive a label: it disappears from cards, pickers and `cello context`, and can't be added to tasks any more. Tasks keep the link underneath, out of sight, and its name stays taken. Only this project's label: another project's label of the same name stays.",
  ))

const label = Command.make("label").pipe(
  Command.withDescription("The project's labels (each project has its own): list, create, update, archive. Put them on tasks with `cello task label`."),
  Command.withSubcommands([labelList, labelCreate, labelUpdate, labelArchive]),
)

// ── milestones ──────────────────────────────────────────────────────────────────────────────────

const milestoneName = Argument.String("name").pipe(Argument.withDescription("The milestone's name; any case."))
const goalFlag = Flag.String("goal").pipe(Flag.optional, Flag.withDescription("What it's for, in one line (markdown)."))
const dueFlag = Flag.String("due").pipe(Flag.optional, Flag.withDescription("Its target date, like 2026-12-01; none clears it."))

/** `--due`, read; a bad date fails before anything is sent. */
const readDue = (value: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isNone(value)) return undefined
    const due = parseDue(value.value)
    if (due !== null && typeof due === "object") return yield* new CliFailure({ message: due.invalid })
    return due
  })

/** The project's milestones with progress, and one of them by name, or a failure listing them. */
const milestoneIn = (client: CelloClient["Service"], ref: ProjectRef, name: string) =>
  Effect.gen(function* () {
    const list = yield* client["milestone.list"]({ project: ref })
    const found = yield* milestoneOrFail(list.milestones.map((s) => s.milestone), name, list.project.key, false)
    return { list, found: found!, progress: list.milestones.find((s) => s.milestone.id === found!.id)!.progress }
  })

const milestoneList = Command.make("list", { project, json }, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const list = yield* withClient((client) => client["milestone.list"]({ project: ref }))
    if (input.json) return yield* printJson(list)
    yield* print(milestoneListText(list, (yield* CliEnv).now()))
  })).pipe(Command.withDescription(
    "The project's milestones in order: each one open or closed, how far along (done of total, Canceled not counted), its target date and goal.",
  ))

const milestoneShow = Command.make("show", { name: milestoneName, project, json }, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const detail = yield* withClient((client) => client["milestone.get"]({ project: ref, name: input.name }))
    if (input.json) return yield* printJson(detail)
    const lines = milestoneHeader(detail.milestone, detail.progress, (yield* CliEnv).now())
    if (detail.tasks.length) lines.push("", ...taskRows(detail, detail.tasks))
    else lines.push("", `No tasks in it yet: \`cello task edit KEY --milestone ${detail.milestone.name}\` puts one in.`)
    yield* print(lines.join("\n"))
  })).pipe(Command.withDescription("One milestone: its goal, date and progress, then its tasks by status (archived ones left out)."))

const milestoneCreate = Command.make("create", { name: milestoneName, goal: goalFlag, due: dueFlag, project, json }, (input) =>
  Effect.gen(function* () {
    const due = yield* readDue(input.due)
    const ref = yield* projectRef(input.project)
    const response = yield* withClient((client) =>
      Effect.gen(function* () {
        const { project: target } = yield* client["milestone.list"]({ project: ref })
        return yield* client["milestone.create"]({
          commandId: newCommandId(),
          projectId: target.id,
          name: input.name,
          ...(Option.isSome(input.goal) ? { goal: input.goal.value } : {}),
          ...(due === undefined ? {} : { targetDate: due }),
        })
      })
    )
    if (input.json) return yield* printJson(response)
    yield* print(`Created milestone ${milestoneLine(response.result)}`)
  })).pipe(Command.withDescription(
    "Make a milestone in the project, last in its order. A name already taken in the project, in any case, is refused; another project may use the same name.",
  ))

const milestoneEdit = Command.make("edit", {
  name: milestoneName,
  rename: Flag.String("name").pipe(Flag.optional, Flag.withDescription("A new name for the milestone.")),
  goal: goalFlag,
  due: dueFlag,
  before: Flag.String("before").pipe(Flag.optional, Flag.withDescription("Move it right before this milestone in the order.")),
  after: Flag.String("after").pipe(Flag.optional, Flag.withDescription("Move it right after this milestone in the order.")),
  project,
  json,
}, (input) =>
  Effect.gen(function* () {
    if ([input.rename, input.goal, input.due, input.before, input.after].every(Option.isNone)) {
      return yield* new CliFailure({ message: "Say what to change: --name, --goal \"…\", --due 2026-12-01 (or none), --before or --after another milestone." })
    }
    const due = yield* readDue(input.due)
    const ref = yield* projectRef(input.project)
    const response = yield* withClient((client) =>
      Effect.gen(function* () {
        const { list, found } = yield* milestoneIn(client, ref, input.name)
        const all = list.milestones.map((s) => s.milestone)
        const neighbor = (value: Option.Option<string>) =>
          Option.isNone(value) ? Effect.succeed(undefined) : Effect.map(milestoneOrFail(all, value.value, list.project.key, false), (m) => m!.id)
        // "--before M2": M2 comes right below it; "--after M2": right above.
        const below = yield* neighbor(input.before)
        const above = yield* neighbor(input.after)
        return yield* client["milestone.update"]({
          commandId: newCommandId(),
          id: found.id,
          ...(Option.isSome(input.rename) ? { name: input.rename.value } : {}),
          ...(Option.isSome(input.goal) ? { goal: input.goal.value } : {}),
          ...(due === undefined ? {} : { targetDate: due }),
          ...(below === undefined ? {} : { after: below }),
          ...(above === undefined ? {} : { before: above }),
        })
      })
    )
    if (input.json) return yield* printJson(response)
    yield* print(response.seq === null ? `Milestone ${response.result.name} is already like that.` : `Updated milestone ${milestoneLine(response.result)}`)
  })).pipe(Command.withDescription("Rename a milestone, change its goal or target date, or move it in the project's order."))

/** Close or reopen a milestone; doing it twice changes nothing. */
const milestoneState = (closing: boolean) =>
  Command.make(closing ? "close" : "reopen", { name: milestoneName, project, json }, (input) =>
    Effect.gen(function* () {
      const ref = yield* projectRef(input.project)
      const written = yield* withClient((client) =>
        Effect.gen(function* () {
          const { found, progress } = yield* milestoneIn(client, ref, input.name)
          const response = yield* client[closing ? "milestone.close" : "milestone.reopen"]({ commandId: newCommandId(), id: found.id })
          return { response, progress }
        })
      )
      if (input.json) return yield* printJson(written.response)
      const { response, progress } = written
      const name = response.result.name
      if (response.seq === null) return yield* print(`Milestone ${name} is already ${closing ? "closed" : "open"}.`)
      yield* print(closing ? `Closed milestone ${name} (${progressText(progress)}).` : `Reopened milestone ${name}.`)
    })).pipe(Command.withDescription(
      closing
        ? "Close a milestone when its work is done. Its tasks stay in it."
        : "Reopen a closed milestone, so tasks can go in it again.",
    ))

const milestone = Command.make("milestone").pipe(
  Command.withDescription(
    "The project's milestones (each project has its own): list, show, create, edit, close, reopen. Put tasks in one with `cello task edit KEY --milestone NAME`.",
  ),
  Command.withSubcommands([milestoneList, milestoneShow, milestoneCreate, milestoneEdit, milestoneState(true), milestoneState(false)]),
)

// ── documents ───────────────────────────────────────────────────────────────────────────────────

const KINDS: ReadonlyArray<DocumentKind> = ["page", "doc", "spec"]
const kindFlag = Flag.String("kind").pipe(Flag.optional, Flag.withDescription("page (the default), doc or spec."))

/** The kind from --kind, or undefined; a failure names the real kinds. */
const kindOf = (value: Option.Option<string>) => {
  if (Option.isNone(value)) return Effect.succeed(undefined)
  const kind = KINDS.find((k) => k === value.value.trim().toLowerCase())
  return kind ? Effect.succeed(kind) : Effect.fail(new CliFailure({ message: `No kind "${value.value}". Use page, doc or spec.` }))
}

/** Where the reader shows a document: the web app `cello start` serves on the same port. */
const pageUrl = (env: Env, projectKey: string, slug: string) => `http://127.0.0.1:${portOf(env)}${pagePath(projectKey, slug)}`

/**
 * The line that hands an agent the link for its reply (CEL-88): in Claude's app an http link opens
 * Claude's own browser, a cello:// one opens Cello.
 */
const replyLine = (link: string) => `Link in replies (opens in Cello): ${link}`

const readFile = (file: string) =>
  Effect.tryPromise({ try: () => Bun.file(file).text(), catch: () => new CliFailure({ message: `Can't read ${file}.` }) })

const docPublish = Command.make("publish", {
  file: Argument.String("file").pipe(Argument.withDescription("The markdown file, or - to read it from stdin.")),
  project,
  json,
  title: Flag.String("title").pipe(Flag.optional, Flag.withDescription("Default: the frontmatter title:, the first # heading, or the file name.")),
  slug: Flag.String("slug").pipe(
    Flag.optional,
    Flag.withDescription("The page's slug (its URL); publishing to it again updates it. Default: the page this file went to before, else one from the title."),
  ),
  kind: kindFlag,
  summary: Flag.String("summary").pipe(Flag.optional, Flag.withDescription("Default: the frontmatter summary:, else the first paragraph.")),
  task: Flag.String("task").pipe(Flag.atLeast(0), Flag.withDescription("Link the page to a task, e.g. CEL-12; repeat it, or separate keys with commas.")),
  asset: Flag.String("asset").pipe(
    Flag.atLeast(0),
    Flag.withDescription("Another file to upload with it (files the markdown links go up by themselves); repeatable."),
  ),
}, (input) =>
  Effect.gen(function* () {
    const kind = yield* kindOf(input.kind)
    const { cwd, env, readStdin, build } = yield* CliEnv
    const ref = yield* projectRef(input.project)
    const source = input.file === "-" ? undefined : path.resolve(cwd, input.file)
    const body = source === undefined ? yield* Effect.promise(readStdin) : yield* readFile(source)
    const { files, skipped } = pageFiles(body, source === undefined ? cwd : path.dirname(source), input.asset, cwd)
    for (const { target, file, reason } of skipped) {
      const why = reason === "missing" ? `isn't there (${file})` : `can't go up with the page (Cello stores ${ACCEPTED})`
      yield* Console.error(`Warning: ${target} ${why}, so the page shows that link as a missing file.`)
    }
    const taskKeys = input.task.flatMap((value) => value.split(",")).map((k) => k.trim()).filter((k) => k !== "")
    const { response, project: found } = yield* withClient((client) =>
      Effect.gen(function* () {
        const response = yield* client["document.publish"]({
          commandId: newCommandId(),
          project: ref,
          body,
          ...(kind === undefined ? {} : { kind }),
          ...(Option.isSome(input.slug) ? { slug: input.slug.value } : {}),
          ...(Option.isSome(input.title) ? { title: input.title.value } : {}),
          ...(Option.isSome(input.summary) ? { summary: input.summary.value } : {}),
          ...(source === undefined ? {} : { sourcePath: source }),
          ...(taskKeys.length ? { taskKeys } : {}),
          ...(files.length ? { files } : {}),
        })
        return { response, project: (yield* client["label.list"]({ project: ref })).project }
      })
    )
    const doc = response.result
    const url = pageUrl(env, found.key, doc.slug)
    const link = celloOpenLink(url, flavorOf(build))
    if (input.json) return yield* printJson({ ...response, url, link })
    const what = `${doc.kind} "${doc.title}"`
    const where = `${url}\n${replyLine(link)}`
    if (response.seq === null) return yield* print(`No changes: ${what} is still version ${doc.version}\n${where}`)
    const fresh = doc.version === 1 && doc.createdAt === doc.updatedAt
    const details = [
      ...(doc.tasks.length ? [`linked to ${doc.tasks.map((t) => t.key).join(", ")}`] : []),
      ...(files.length ? [`with ${plural(files.length, "file")}`] : []),
    ]
    const head = fresh ? `Published ${what} (version 1)` : `Updated ${what} to version ${doc.version}`
    yield* print(`${[head, ...details].join(", ")}\n${where}`)
  })).pipe(Command.withDescription(
    "Publish a markdown report, plan or summary as a page in Cello and print its URL, and the cello:// link to put in replies.",
  ))

const docList = Command.make("list", { project, json, kind: kindFlag }, (input) =>
  Effect.gen(function* () {
    const kind = yield* kindOf(input.kind)
    const ref = yield* projectRef(input.project)
    const result = yield* withClient((client) => client["document.list"]({ project: ref, ...(kind === undefined ? {} : { kind }) }))
    if (input.json) return yield* printJson(result)
    if (result.documents.length === 0) {
      return yield* print(
        `No ${kind ? `${kind}s` : "documents"} in ${result.project.key} yet. Publish one with \`cello doc publish report.md${kind && kind !== "page" ? ` --kind ${kind}` : ""}\`.`,
      )
    }
    const now = (yield* CliEnv).now()
    const linked = result.documents.some((d) => d.tasks.length > 0)
    yield* print(columns(result.documents.map((d) => [
      d.slug,
      d.kind,
      `v${d.version}`,
      d.title,
      ...(linked ? [d.tasks.map((t) => t.key).join(",")] : []),
      ago(d.updatedAt, now),
    ])).join("\n"))
  })).pipe(Command.withDescription("The project's docs, specs and pages, newest first."))

const docGet = Command.make("get", {
  slug: Argument.String("slug").pipe(Argument.withDescription("The page's slug, e.g. billing-audit.")),
  project,
  json,
  version: Flag.Int("version").pipe(Flag.optional, Flag.withDescription("An older version, by number.")),
}, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const doc = yield* withClient((client) =>
      client["document.get"]({ project: ref, slug: input.slug, ...(Option.isSome(input.version) ? { version: input.version.value } : {}) })
    )
    yield* input.json ? printJson(doc) : print(doc.body)
  })).pipe(Command.withDescription("Print a page's markdown, to read it back or continue from it."))

const docArchive = Command.make("archive", {
  slug: Argument.String("slug").pipe(Argument.withDescription("The page's slug, e.g. billing-audit.")),
  project,
  json,
}, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const response = yield* withClient((client) => client["document.archive"]({ commandId: newCommandId(), project: ref, slug: input.slug }))
    if (input.json) return yield* printJson(response)
    yield* print(`Archived ${response.result.kind} "${response.result.title}"`)
  })).pipe(Command.withDescription("Hide a page from the Docs tab; its link keeps working, and publishing it again brings it back."))

const doc = Command.make("doc").pipe(
  Command.withDescription("Pages, docs and specs: publish, list, get, archive."),
  Command.withSubcommands([docPublish, docList, docGet, docArchive]),
)

// ── open (CEL-88) ───────────────────────────────────────────────────────────────────────────────

const openCommand = Command.make("open", {
  target: Argument.String("target").pipe(
    Argument.withDescription("A page's slug (billing-audit), its address (http://127.0.0.1:4747/CEL/pages/billing-audit), or a task key (CEL-12)."),
  ),
  project,
  json,
  print: Flag.Boolean("print").pipe(Flag.withDefault(false), Flag.withDescription("Print the link without opening it.")),
}, (input) =>
  Effect.gen(function* () {
    const { env, open, build } = yield* CliEnv
    const target = openTarget(input.target, flavorOf(build))
    if (target === null) {
      return yield* new CliFailure({
        message: `Can't open "${input.target}": give a page's address, its slug (billing-audit) or a task key (CEL-12).`,
      })
    }
    // A slug is looked up first, so a typo fails here instead of opening a page that isn't there.
    const { link, name, url } = target.kind === "task"
      ? { link: target.link, name: target.key, url: null }
      : target.kind === "page"
      ? { link: target.link, name: target.url, url: target.url }
      : yield* Effect.gen(function* () {
        const ref = yield* projectRef(input.project)
        const projectKey = yield* withClient((client) =>
          Effect.gen(function* () {
            yield* client["document.get"]({ project: ref, slug: target.slug })
            return (yield* client["label.list"]({ project: ref })).project.key
          })
        )
        const url = pageUrl(env, projectKey, target.slug)
        return { link: celloOpenLink(url, flavorOf(build)), name: url, url }
      })
    if (!input.print) {
      yield* Effect.tryPromise({
        try: () => open(link),
        catch: (error) => new CliFailure({
          message: [
            `Couldn't open it in Cello: ${error instanceof Error ? error.message : String(error)}`,
            "Is Cello's desktop app installed? The link, for your reply, is still:",
            link,
          ].join("\n"),
        }),
      })
    }
    if (input.json) return yield* printJson({ link, url, opened: !input.print })
    if (input.print) return yield* print(link)
    yield* print(`Opened ${name} in Cello.\n${replyLine(link)}`)
  })).pipe(Command.withDescription(
    "Open a page or a task in Cello's desktop app, and print its cello:// link: the link to put in replies, never the http one.",
  ))

// ── search (CEL-11) ─────────────────────────────────────────────────────────────────────────────

const searchCommand = Command.make("search", {
  query: Argument.String("query").pipe(
    Argument.atLeast(1),
    Argument.withDescription("Words to find (each matches the start of a word, all of them required), or a task key like CEL-15."),
  ),
  kind: Flag.String("kind").pipe(
    Flag.optional,
    Flag.withDescription("Only these kinds, comma-separated: task, comment, packet, page (docs and specs too), project, label."),
  ),
  limit: Flag.Int("limit").pipe(Flag.withDefault(5), Flag.withDescription("How many hits to print per kind, best first (1 to 50).")),
  project,
  json: Flag.Boolean("json").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Print the results as JSON for scripts: query, terms, key, jump (the task a key names) and groups of hits with their matched ranges."),
  ),
}, (input) =>
  Effect.gen(function* () {
    const kindText = Option.getOrUndefined(input.kind)
    const kinds = kindText === undefined
      ? undefined
      : yield* Effect.try({ try: () => kindsOf(kindText), catch: (error) => new CliFailure({ message: (error as Error).message }) })
    const ref = yield* projectRef(input.project)
    const results = yield* withClient((client) =>
      client["search.query"]({ query: input.query.join(" "), project: ref, limit: input.limit, ...(kinds ? { kinds } : {}) }))
    if (input.json) return yield* printJson(results)
    const scope = Option.isSome(input.project) ? input.project.value.toUpperCase() : "this project"
    yield* print(searchText(results, { now: (yield* CliEnv).now(), scope }))
  })).pipe(Command.withDescription(
    "Search the project: task keys, titles and descriptions, comments, review packets, pages and docs, and project and label names. " +
      "Each word matches the start of a word, stemmed (videos finds video), and all of them must match; a task key (CEL-15) " +
      "prints that task, then everything that mentions it or is on it. Results come grouped by kind, best match first, with the " +
      "matched words in [brackets]. The ⌘K bar in the app runs the same search.",
  ), Command.withShortDescription("Search tasks, comments, packets, docs, projects and labels."), Command.withExamples([
    { command: "cello search evidence video", description: "Everything that mentions both words, grouped by kind" },
    { command: "cello search CEL-15", description: "The task, then the tasks, comments and packets that mention it" },
    { command: "cello search backup --kind comment,packet", description: "Only comments and review packets" },
    { command: "cello search restore --kind page --limit 20", description: "Up to 20 pages, docs and specs" },
    { command: "cello search stage --json | jq -r '.groups[] | select(.kind == \"task\") | .hits[].taskKey'", description: "The keys of matching tasks" },
  ]))

// ── related (CEL-215) ───────────────────────────────────────────────────────────────────────────

const relatedCommand = Command.make("related", {
  key: Argument.String("key").pipe(Argument.withDescription("The task key, e.g. CEL-215.")),
  depth: Flag.Int("depth").pipe(
    Flag.withDefault(1),
    Flag.withDescription("How many steps out to look: 1 (default) is what links to the task directly; 2 adds what those tasks and pages link to."),
  ),
  json: Flag.Boolean("json").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Print the graph as JSON for scripts: root, depth, nodes (tasks and pages) and edges between them."),
  ),
}, (input) =>
  Effect.gen(function* () {
    const graph = yield* withClient((client) => client["task.related"]({ key: input.key, depth: input.depth }))
    if (input.json) return yield* printJson(graph)
    yield* print(relatedText(graph))
  })).pipe(Command.withDescription(
    "Show what is linked to a task: its parent and subtasks, the tasks that name it (in a description or comment) " +
      "and the ones it names, and the pages linked to it. Run it before you plan or build, to find the pages around a task. " +
      "--depth 2 adds what those tasks and pages are linked to. Archived tasks are left out.",
  ), Command.withShortDescription("Show what is linked to a task: tasks and pages."), Command.withExamples([
    { command: "cello related CEL-215", description: "Subtasks, tasks that name it, and pages" },
    { command: "cello related CEL-215 --depth 2", description: "Also what those tasks and pages are linked to" },
    { command: "cello related CEL-215 --json | jq -r '.nodes[] | select(.type == \"document\") | .slug'", description: "The slugs of the pages linked to it" },
  ]))

// ── backups ─────────────────────────────────────────────────────────────────────────────────────

const backupLines = (backup: Backup) => [
  `Backed up to ${backup.path}`,
  `  database  ${formatBytes(backup.dbBytes)}`,
  backup.assets.files === 0
    ? "  assets    none yet"
    : `  assets    ${plural(backup.assets.files, "file")}, ${formatBytes(backup.assets.bytes)}: ${backup.assets.linked} linked to the previous backup, ` +
      `${backup.assets.copied} copied (${formatBytes(backup.assets.copiedBytes)} new)`,
]

const backupJson = Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the backup as JSON (id, path, sizes, file counts) for scripts."))

const backupCreate = Command.make("backup", { json: backupJson }, (input) =>
  Effect.gen(function* () {
    const { env, now } = yield* CliEnv
    const dataDir = dataDirOf(env)
    const taken = yield* withClient(
      (client) => Effect.map(client["backup.create"]({}), (backup) => ({ backup, direct: false })),
      { whenDown: Effect.map(backupOffline({ dataDir }), (backup) => ({ backup, direct: true })) },
    ).pipe(
      // The server's disk failing is a defect there, and arrives here as one.
      Effect.catchDefect((defect) =>
        Effect.fail(new CliFailure({ message: explain(new BackupFailed({ dataDir, reason: reasonOf(defect) }), { port: portOf(env), now: now() }) }))
      ),
    )
    if (input.json) return yield* printJson(taken.backup)
    yield* print([
      ...(taken.direct ? [`Cello isn't running, so the backup was taken straight from ${dataDir}.`] : []),
      ...backupLines(taken.backup),
    ].join("\n"))
  })).pipe(Command.withDescription(
    "Back up the database and every evidence file (videos, screenshots, page images) now, into " +
      "<data folder>/backups/<YYYYMMDD-HHMMSS>/, and print the folder, its size and how many files were linked or copied. " +
      "The server already takes one a day and keeps 14 of those; take one by hand before something risky, like a bulk change or " +
      "trying a new build on your real board. Files unchanged since the previous backup become hard links to it, so a " +
      "backup only adds what changed. Talks to the running server on CELLO_PORT; with none running, it backs up " +
      "CELLO_DATA_DIR (default ~/.cello) itself.",
  ), Command.withShortDescription("Back up the database and evidence files now."), Command.withExamples([
    { command: "cello backup", description: "Take a backup now; prints its folder and how many files were linked or copied" },
    { command: "cello backup --json", description: "The same, as JSON for a script" },
    { command: "CELLO_DATA_DIR=/path/to/data cello backup", description: "Back up another data folder (with no server running for it)" },
  ]))

const backupList = Command.make("list", {
  json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the backups as a JSON array, newest first, for scripts.")),
}, (input) =>
  Effect.gen(function* () {
    const dataDir = dataDirOf((yield* CliEnv).env)
    const backups = yield* withClient((client) => client["backup.list"]({}), { whenDown: listBackups({ dataDir }) })
    if (input.json) return yield* printJson(backups)
    if (backups.length === 0) {
      return yield* print(`No backups in ${path.join(dataDir, BACKUPS_DIR)} yet. Take one with \`cello backup\`; the server also takes one every day.`)
    }
    const noted = backups.some((b) => b.note !== null)
    yield* print(columns(backups.map((b) => [
      b.id,
      localTime(b.createdAt),
      b.kind,
      formatBytes(b.dbBytes + b.assets.bytes),
      plural(b.assets.files, "file"),
      ...(noted ? [b.note ?? ""] : []),
    ])).join("\n"))
  })).pipe(Command.withDescription(
    "List the backups, newest first: the id (the folder name, which `cello restore` takes), when it was taken, its kind " +
      "(auto: the daily one; manual: `cello backup`; safety: the copy of the current state `cello restore` takes first, " +
      "which undoes that restore), its size (the database plus its files, counting files shared with other backups in " +
      "each) and how many evidence files it holds. The newest 14 of each kind are kept. Use it to pick a backup to " +
      "restore. Only Cello's own backups are listed; other folders in backups/ are left alone. Works whether or not " +
      "Cello is running.",
  ), Command.withShortDescription("List the backups, newest first."), Command.withExamples([
    { command: "cello backup list", description: "Every backup: id, time, kind, size and file count" },
    { command: "cello backup list --json | jq -r '.[0].id'", description: "The newest backup's id" },
    { command: "CELLO_DATA_DIR=/path/to/data cello backup list", description: "Another data folder's backups" },
  ]))

const backup = backupCreate.pipe(Command.withSubcommands([backupList]))

const restoreCommand = Command.make("restore", {
  id: Argument.String("id").pipe(Argument.withDescription("The backup to restore: its id from `cello backup list`, e.g. 20261115-120000.")),
  json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print what was restored, and the safety backup, as JSON.")),
}, (input) =>
  Effect.gen(function* () {
    const { env, now } = yield* CliEnv
    const restored = yield* restore({ dataDir: dataDirOf(env), id: input.id }).pipe(
      Effect.mapError((error) => new CliFailure({ message: explain(error, { port: portOf(env), now: now() }) })),
    )
    if (input.json) return yield* printJson(restored)
    const { backup, safety, assets } = restored
    yield* print([
      `Restored backup ${backup.id} (${backup.kind}, taken ${localTime(backup.createdAt)})`,
      `  database  ${formatBytes(backup.dbBytes)}, schema level ${backup.schemaLevel}`,
      `  assets    ${plural(assets.files, "file")}, ${formatBytes(assets.bytes)}`,
      ...(assets.files < assets.expected
        ? [`  warning   the backup's manifest lists ${assets.expected} evidence files but only ${assets.files} were there to restore ` +
          "(was its assets/ folder changed by hand?); reviews and pages may show missing files."]
        : []),
      safety
        ? `What it replaced is saved as backup ${safety.id}; \`cello restore ${safety.id}\` brings it back.`
        : "The data folder held nothing before, so there was nothing to save.",
      "Start Cello again: `cello start`, or open the desktop app.",
    ].join("\n"))
  })).pipe(Command.withDescription(
    "Put a backup's database and evidence files back in place of the current ones, in CELLO_DATA_DIR (default " +
      "~/.cello). Use it when the board's data is lost or damaged. Stop Cello first (Ctrl-C where `cello start` runs, or " +
      "quit the desktop app): restore refuses while a server holds the data folder. It first takes a safety backup of the " +
      "current state (kind safety, \"before restoring <id>\"), so restoring that one undoes it. Agents run it only when the human asks.",
  ), Command.withShortDescription("Put a backup back in place of the current data (stop Cello first)."), Command.withExamples([
    { command: "cello backup list", description: "First, pick the backup to restore" },
    { command: "cello restore 20261115-120000", description: "Restore it; the current state is backed up first" },
    { command: "cello restore 20261115-130501", description: "Undo that restore: restore the \"before restoring\" backup it printed" },
  ]))

// ── build history (CEL-50) ──────────────────────────────────────────────────────────────────────

const buildsCommand = Command.make("builds", {
  limit: Flag.Int("limit").pipe(Flag.withDefault(20), Flag.withDescription("How many builds to list, newest first (1 to 200).")),
  before: Flag.Int("before").pipe(
    Flag.optional,
    Flag.withDescription("List the builds older than this build number: the number the previous list's \"Older builds\" line gives."),
  ),
  json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print the page as JSON (builds, running, next) for scripts.")),
}, (input) =>
  Effect.gen(function* () {
    const page = yield* withClient((client) =>
      client["builds.list"]({ limit: input.limit, ...(Option.isSome(input.before) ? { before: input.before.value } : {}) }))
    if (input.json) return yield* printJson(page)
    yield* print(buildsText(page, (yield* CliEnv).now()))
  })).pipe(Command.withDescription(
    "List the builds of Cello the server has run, newest first: each build's number, commit and version, when it went live " +
      "and for how long (until the next build went live), which one is running now, and the commits merged since the build " +
      "before it (merge subjects name their tasks). The server records a build the first time it starts on it; restarting the " +
      "same build adds nothing. Use it to tell whether a merged task is deployed yet, or what a deploy brought in.",
  ), Command.withShortDescription("List the builds the server has run, newest first, with what changed."), Command.withExamples([
    { command: "cello builds", description: "The newest 20 builds, with their changes" },
    { command: "cello builds --limit 5", description: "Only the newest 5" },
    { command: "cello builds --before 12", description: "The builds before #12 (the next page)" },
    { command: "cello builds --limit 1 --json | jq -r '.builds[0].changes[]'", description: "What the newest build brought in, one commit per line" },
  ]))

// ── the testing profile (CEL-89) ────────────────────────────────────────────────────────────────

const PROFILE_FIELDS_TEXT =
  "install, unit, typecheck, ui.runsIn (local or docker), app.start, app.url, e2e.<surface>.run, e2e.<surface>.videos, " +
  "e2e.<surface>.screenshots (surface: web, desktop, …), evidence.ui, evidence.cli, review.env or never.touch"
const profileField = Argument.String("field").pipe(Argument.withDescription(`The field: ${PROFILE_FIELDS_TEXT}.`))

const profileShow = Command.make("profile", { project, json }, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const ctx = yield* withClient((client) => Effect.all([client["label.list"]({ project: ref }), client["profile.get"]({ project: ref })]))
    const [who, profile] = ctx
    if (input.json) return yield* printJson(profile)
    const key = who.project.key
    if (profile.fields.length === 0) {
      return yield* print(`Testing profile of ${key}: nothing set yet. \`cello init\` detects what it can; set a field with \`cello profile set <field> "<value>"\`.`)
    }
    const missing = missingFields(profile.fields)
    yield* print([
      `Testing profile of ${key}: current best knowledge of how to test this repo; fix a field when a command in it fails or the repo changes.`,
      ...indent(profileLines(profile.fields, (yield* CliEnv).now())),
      ...(missing.length ? [`Missing: ${missing.join(", ")}.`] : []),
    ].join("\n"))
  })).pipe(
    Command.withDescription(
      "Show the project's testing profile: how to install, run the unit tests and typecheck, start the app, run each e2e surface and where " +
        "its videos and screenshots land, and what evidence to bring. Each field says who set it (detected by `cello init`, an " +
        "agent, or the human) and when. It's current best knowledge, not a fixed config: `cello profile set` fixes a field.",
    ),
    Command.withShortDescription("Show how to test this repo and collect evidence."),
  )

/** "Set unit to `bun run test`." / "Confirmed unit: `…`." / "Unset unit." / "unit wasn't set." / the human's value kept. */
const profileSetText = (field: string, written: ProfileWrite, value: string | null) => {
  const stored = written.profile.fields.find((f) => f.field === field)?.value ?? value
  if (written.kept.includes(field)) return `${field} is already \`${stored}\`, set by the human; left as it is.`
  if (value === null) return written.written.includes(field) ? `Unset ${field}.` : `${field} wasn't set.`
  return written.confirmed.includes(field) ? `Confirmed ${field}: \`${stored}\`.` : `Set ${field} to \`${stored}\`.`
}

const profileSet = Command.make("set", {
  field: profileField,
  value: Argument.String("value").pipe(Argument.withDescription("Its new value, e.g. \"bun run test\"; quote it when it has spaces.")),
  project,
  json,
}, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const { result } = yield* withClient((client) =>
      client["profile.set"]({ commandId: newCommandId(), project: ref, set: [{ field: input.field, value: input.value }] })
    )
    if (input.json) return yield* printJson(result.profile)
    yield* print(profileSetText(input.field, result, input.value))
  })).pipe(Command.withDescription(
    "Set one field of the testing profile. Do it when a command in the profile fails or the repo changed (a new script, port or e2e " +
      "tool), and say so on the card. Setting the value it already has confirms it. The CLI can't change a field the human set: " +
      "say so in a comment on your task.",
  ))

const profileUnset = Command.make("unset", { field: profileField, project, json }, (input) =>
  Effect.gen(function* () {
    const ref = yield* projectRef(input.project)
    const { result } = yield* withClient((client) =>
      client["profile.set"]({ commandId: newCommandId(), project: ref, set: [], unset: [input.field] })
    )
    if (input.json) return yield* printJson(result.profile)
    yield* print(profileSetText(input.field, result, null))
  })).pipe(Command.withDescription(
    "Remove a field from the testing profile, when it no longer applies (the e2e surface is gone, the app has no dev server). " +
      "The CLI can't unset a field the human set.",
  ))

const profile = profileShow.pipe(Command.withSubcommands([profileSet, profileUnset]))

// ── setting up a repo (CEL-41) ──────────────────────────────────────────────────────────────────

/** Where the board shows a project: the web app `cello start` serves on the same port. */
const boardUrl = (env: Env, projectKey: string) => `http://127.0.0.1:${portOf(env)}/${projectKey}`

/** What `cello init --agents-md` says it did to the agents file, with the section's changed lines when it rewrote it. */
const agentsMdLines = (done: AgentsResult): ReadonlyArray<string> => {
  const section = "\"Tracking work in Cello\" section"
  const diff = indent([...done.diff])
  switch (done.change) {
    case "added":
      return [`Added the ${section} to ${done.file} (uncommitted).`]
    case "updated":
      return done.backup === null
        ? [`Updated the ${section} in ${done.file} to the current text (uncommitted):`, ...diff]
        : [
          `Updated the ${section} in ${done.file} to the current text (uncommitted). Its text wasn't exactly what Cello wrote, ` +
          `so the old file is kept as ${done.backup}; move any notes outside the markers. What changed:`,
          ...diff,
        ]
    case "replaced":
      return [
        `Replaced the old ${section} in ${done.file} with the current one, between cello:agents-md markers so later runs update it ` +
        `(uncommitted). Kept the old file as ${done.backup}. What changed:`,
        ...diff,
      ]
    case "unchanged":
      return [`The ${section} in ${done.file} is already current.`]
    case "customised":
      return [
        `${done.file} has its own 'Tracking work in Cello' section with lines Cello didn't write; leaving it. Run with \`--replace\` to swap ` +
        "it for Cello's (the old file is kept as .bak), or add the markers by hand. What swapping it would change:",
        ...diff,
      ]
    case "foreign":
      return [
        `${done.file} has a ${section} that isn't Cello's (it doesn't mention \`cello guide\` or \`cello context\`); left it as it is. ` +
        "Rename or remove it, then run this again to add Cello's.",
      ]
  }
}

const init = Command.make("init", {
  name: Flag.String("name").pipe(Flag.optional, Flag.withDescription("The project's name. Default: the repository's folder name.")),
  key: Flag.String("key").pipe(
    Flag.optional,
    Flag.withDescription("Its task key: 2 to 10 letters or digits, starting with a letter (THAI gives THAI-1, THAI-2…). Default: one made from the name that no project has."),
  ),
  workspace: Flag.String("workspace").pipe(Flag.optional, Flag.withDescription("The workspace to put it in, by name. Default: the first one.")),
  agentsMd: Flag.Boolean("agents-md").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Also add the \"Tracking work in Cello\" section to this checkout's AGENTS.md (CLAUDE.md when there's no AGENTS.md), or bring the one there up to date.",
    ),
  ),
  replace: Flag.Boolean("replace").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "With --agents-md: swap an old \"Tracking work in Cello\" section that has lines Cello didn't write for Cello's current one " +
        "(the old file is kept as .bak). Without it, such a section is left as it is.",
    ),
  ),
  skipDetect: Flag.Boolean("skip-detect").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Don't inspect the repo: no testing report, and the testing profile is left as it is."),
  ),
  json: Flag.Boolean("json").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Print JSON: created, project, url, testing ({ detection: { stack, packageManager, tools, fields, unresolved ([{ field, why }]: found but not settled, so not written), readiness }, written, kept, cleared (detected fields this run didn't find, so removed) }), " +
        "profile (the testing profile after it) and agentsMd ({ file, changed, change: added, " +
        "updated, replaced, unchanged, customised or foreign, backup, diff }), each null when not asked for or not reached, and error " +
        "when detection or --agents-md failed.",
    ),
  ),
}, (input) =>
  Effect.gen(function* () {
    const { cwd, env } = yield* CliEnv
    const repoPath = repoRootFor(cwd)
    const checkout = checkoutRootFor(cwd)
    if (repoPath === null || checkout === null) {
      return yield* new CliFailure({
        message: "This folder isn't in a git repository. Run `cello init` inside the repo you want to track (`git init` first for a new one).",
      })
    }
    const { project, created } = yield* withClient((client) =>
      Effect.gen(function* () {
        // label.list names the project a repo is linked to, and fails NotFound when there is none.
        const linkedProject = client["label.list"]({ project: { repoPath } }).pipe(
          Effect.map((l): Project | null => l.project),
          Effect.catchTag("NotFound", () => Effect.succeed(null)),
        )
        const linked = yield* linkedProject
        if (linked) return { project: linked, created: false }
        const { workspaces } = yield* client["snapshot.get"]({})
        const workspace = Option.isSome(input.workspace) ? yield* byName("workspace", workspaces, input.workspace.value) : workspaces[0]!
        return yield* client["project.create"]({
          commandId: newCommandId(),
          workspaceId: workspace.id,
          name: Option.getOrElse(input.name, () => path.basename(repoPath)),
          repoPath,
          ...(Option.isSome(input.key) ? { key: input.key.value } : {}),
        }).pipe(
          Effect.map((written) => ({ project: written.result, created: true })),
          Effect.catchTag("Invalid", (e) =>
            Effect.gen(function* () {
              if (e.field === "key") {
                return yield* new CliFailure({ message: `--key ${Option.getOrElse(input.key, () => "")} won't do: a key ${e.reason}.` })
              }
              if (e.field !== "repoPath") return yield* e
              // Another `cello init` may have linked it a moment ago; otherwise an archived project holds the path.
              const now = yield* linkedProject
              if (now) return { project: now, created: false }
              return yield* new CliFailure({ message: `${repoPath} is ${e.reason}, so it can't be linked again. Ask the human what to do with it.` })
            })),
        )
      })
    )
    const url = boardUrl(env, project.key)
    const ignored = (["key", "name", "workspace"] as const).filter((flag) => Option.isSome(input[flag])).map((flag) => `--${flag}`)
    // Said first, so a failing --agents-md still leaves the project's state on screen.
    if (!input.json) {
      yield* print([
        created
          ? `Created project ${project.key} · ${project.name} for ${repoPath} (tasks ${project.key}-1, ${project.key}-2, …)`
          : `This repo is already project ${project.key} · ${project.name} (${project.repoPath ?? repoPath}); the project itself is unchanged.` +
            (ignored.length ? ` ${andList(ignored)} only ${ignored.length === 1 ? "applies" : "apply"} to a new project.` : ""),
        url,
      ].join("\n"))
    }
    // The rest of the setup. What it did is kept even when a later step fails, so it can be reported.
    const done: {
      testing: { detection: Detection; written: ReadonlyArray<string>; kept: ReadonlyArray<string>; cleared: ReadonlyArray<string> } | null
      profile: ProfileWrite["profile"] | null
      agentsMd: ReturnType<typeof addAgentsSection> | null
    } = { testing: null, profile: null, agentsMd: null }
    const failure = yield* Effect.gen(function* () {
      // CEL-89: what this checkout tests with, as a first draft of the profile. Detected values only fill
      // fields that are empty or were detected before; the server keeps what an agent or the human set.
      if (!input.skipDetect) {
        const detection = detectRepo(readRepoFacts(checkout), machineFacts(env))
        const { result } = yield* withClient((client) =>
          client["profile.set"]({
            commandId: newCommandId(),
            project: { key: project.key },
            set: Object.entries(detection.fields).map(([field, value]) => ({ field, value })),
            detected: true,
          })
        )
        done.testing = { detection, written: result.written, kept: result.kept, cleared: result.cleared }
        done.profile = result.profile
        if (!input.json) yield* print([...readinessLines(detection), ...wroteLines({ ...result, found: Object.keys(detection.fields).length, profile: result.profile.fields.length })].join("\n"))
      }
      if (input.agentsMd) {
        done.agentsMd = yield* Effect.try({
          try: () => addAgentsSection(checkout, GUIDE, project.key, { replace: input.replace }),
          catch: (e) => new CliFailure({ message: `Can't add the Cello section to ${agentsFile(checkout)}: ${(e as Error).message}.` }),
        })
      }
    }).pipe(
      Effect.as(null),
      Effect.catch((e) => Effect.succeed(new CliFailure({ message: `Project ${project.key} is set up, but the next step failed: ${e.message}` }))),
    )
    const { agentsMd } = done
    if (input.json) {
      yield* printJson({
        created,
        project,
        url,
        testing: done.testing,
        profile: done.profile,
        agentsMd,
        ...(failure ? { error: failure.message } : {}),
      })
    } else {
      if (agentsMd !== null) yield* print(agentsMdLines(agentsMd).join("\n"))
    }
    if (failure) return yield* failure
  })).pipe(Command.withDescription(
    "Make the git repository you're in a Cello project: creates it with this repo's path (the main checkout's, from a worktree), " +
      "named after the folder, with a free key made from the name, and prints its key and board URL. In a repo that's already a " +
      "project it says which one and changes nothing. Then it inspects the repo (test runner, typecheck, e2e tool, how to start the app, " +
      "and ffmpeg, Docker and Playwright's browsers on this machine), prints a readiness report per kind of evidence with what to do " +
      "about what's missing, and writes what it found into the project's testing profile where a field is empty or was detected " +
      "before, clearing detected values it no longer finds. --agents-md does the rest of the setup; it is safe to run again.",
  ))

const guide = Command.make("guide", {}, () => print(GUIDE)).pipe(
  Command.withDescription("Print the full guide for agents: concepts, workflow, examples, errors and every command (docs/cli.md)."),
)

const task = Command.make("task").pipe(
  Command.withDescription("Tasks: list, get, create, edit, move, label, comment, react."),
  Command.withSubcommands([list, get, create, edit, move, taskLabel, comment, react]),
)

const startCommand = Command.make("start", {}, () => start).pipe(
  Command.withDescription("Run the Cello server on 127.0.0.1:4747 with data in ~/.cello (CELLO_PORT, CELLO_DATA_DIR), serving its built-in web app, or every file in CELLO_WEB_DIR when that folder has an index.html."),
)

// ── the background service (CEL-81) ─────────────────────────────────────────────────────────────

/** Which build the server on `port` is; null when nothing answers there. */
const serverBuildAt = (port: number) =>
  Effect.gen(function* () {
    const cliEnv = yield* CliEnv
    return yield* withClient(
      (client) => Effect.map(client["server.build"]({}), (build) => ({ version: build.version, commit: build.commit })),
      { whenDown: Effect.succeed(null) },
    ).pipe(
      Effect.provideService(CliEnv, { ...cliEnv, env: { ...cliEnv.env, CELLO_PORT: String(port) } }),
      Effect.catch(() => Effect.succeed(null)),
    )
  })

const serviceInstall = Command.make("install", {
  replace: Flag.Boolean("replace").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Replace what's in the way, after naming it: a Cello server started another way (`cello start` in a terminal, the desktop app) " +
        "that holds the data folder, which it stops by the pid in its lock, and only after checking that pid is a Cello server " +
        "answering on the lock's port; and an installed service that runs another binary, data folder or port. Without it, install " +
        "refuses and says what's there.",
    ),
  ),
  temporary: Flag.Boolean("temporary").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Install even though this cello is in a temp folder or a git worktree (.claude/worktrees/), which can disappear and leave the " +
        "service with nothing to run. For trying a build; tests use it.",
    ),
  ),
}, (input) =>
  Effect.flatMap(installService({ replace: input.replace, temporary: input.temporary }, serverBuildAt), (done) => print(installText(done)))).pipe(
  Command.withDescription(
    "Run Cello's server as a macOS background service: writes the launchd user agent dev.cello.server to " +
      "~/Library/LaunchAgents/dev.cello.server.plist and loads it, so `cello start` runs now, at every login, and again within " +
      "5 seconds whenever it stops. It runs this cello binary (the absolute path, symlinks resolved), with CELLO_DATA_DIR " +
      "(default ~/.cello) and CELLO_PORT (default 4747) as they are now, and logs to <data folder>/logs/server.log. Installing " +
      "again replaces it (after a rebuild that moved, or to change the port). Refuses while another server holds the data folder.",
  ),
  Command.withShortDescription("Run the server as a background service from login (macOS)."),
  Command.withExamples([
    { command: "cello service install", description: "Install and start it; prints what runs, its data folder, port and log" },
    { command: "cello service install --replace", description: "Stop the `cello start` that holds the data folder, then install" },
  ]),
)

const serviceStatusCommand = Command.make("status", {
  json: Flag.Boolean("json").pipe(
    Flag.withDefault(false),
    Flag.withDescription(
      "Print JSON: installed, plist, program, programExists, dataDir, port, logPath, loaded, running, pid, lastExit, server " +
        "({ version, commit } or null), logTail and holder ({ pid, port } of the server holding the data folder, or null).",
    ),
  ),
}, (input) =>
  Effect.gen(function* () {
    const status = yield* serviceStatus(serverBuildAt)
    yield* input.json ? printJson(status) : print(statusText(status))
  })).pipe(
    Command.withDescription(
      "Show the background service: whether it's installed and running, its pid, the program and data folder it runs with, " +
        "whether its server answers and which build it is, the plist and log paths, and the log's last 10 lines. Flags a plist " +
        "whose program no longer exists (the repo moved or the build was deleted). Without the service, says whether a server " +
        "runs anyway.",
    ),
    Command.withShortDescription("Is the background service installed and running?"),
  )

const serviceRestart = Command.make("restart", {}, () =>
  Effect.flatMap(restartService(serverBuildAt), ({ program, pid, port }) => print(restartedText(program, pid, port)))).pipe(
    Command.withDescription(
      "Restart the background service: launchd sends its server SIGTERM (the clean shutdown; never a kill), starts the program " +
        "again, and this waits up to 30 s for the new server to answer, then prints its pid. A stopped service is started instead. " +
        "Cello's own deploys run it from `bun run release` in the Cello repository, after a backup; deploying by hand: cello backup, replace the binary, then restart.",
    ),
    Command.withShortDescription("Restart the background service, e.g. after a rebuild."),
  )

const serviceUninstall = Command.make("uninstall", {}, () =>
  Effect.gen(function* () {
    const removed = yield* uninstallService
    if (!removed) return yield* print("The background service isn't installed; nothing to remove.")
    yield* print([
      "Removed the background service: its server stopped, and nothing starts Cello at login any more.",
      `Your data in ${removed.dataDir} is untouched; the log stays in ${removed.logPath}.`,
      "Run `cello start` (or open the desktop app) to use Cello without the service.",
    ].join("\n"))
  })).pipe(
    Command.withDescription(
      "Remove the background service: unloads it from launchd (stopping its server) and deletes its plist. The data folder and " +
        "the log are left as they are.",
    ),
    Command.withShortDescription("Stop and remove the background service; data stays."),
  )

const service = Command.make("service").pipe(
  Command.withDescription(
    "Cello's server as a macOS background service (a launchd user agent), so it runs from login whether or not the desktop app " +
      "is open: install, status, restart, uninstall.",
  ),
  Command.withSubcommands([serviceInstall, serviceStatusCommand, serviceRestart, serviceUninstall]),
)

export const cello = Command.make("cello").pipe(
  Command.withDescription("A local task board for you and your coding agents."),
  Command.withSubcommands([context, init, profile, task, label, milestone, doc, openCommand, searchCommand, relatedCommand, guide, startCommand, service, backup, restoreCommand, buildsCommand]),
)

/**
 * Runs `cello` with these arguments (without the program name). A defect (a failing disk, a bug)
 * still ends in one printed sentence instead of a silent exit.
 */
export const run = (raw: ReadonlyArray<string>) => {
  const args = labelArgs(raw)
  return Effect.flatMap(Effect.service(CliEnv), ({ build }) => Command.runWith(cello, { version: versionText(build) })(args)).pipe(
    Effect.catchDefect((defect) => Effect.fail(new CliFailure({ message: `Something went wrong: ${reasonOf(defect)}` }))),
  )
}
