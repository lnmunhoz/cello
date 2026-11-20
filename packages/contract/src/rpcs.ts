// Every RPC. Writes carry a client-made commandId and return { result, seq }.
import * as Context from "effect/Context"
import * as Schema from "effect/Schema"
import * as Rpc from "effect/rpc/Rpc"
import * as RpcGroup from "effect/rpc/RpcGroup"
import * as RpcMiddleware from "effect/rpc/RpcMiddleware"
import { LogUpdate } from "./agentLog.ts"
import { Backup } from "./backups.ts"
import { BuildPage, ServerBuild } from "./build.ts"
import {
  AgentSession,
  Ask,
  Comment,
  Document,
  DocumentKind,
  DocumentSummary,
  DocumentVersion,
  DueDate,
  Id,
  Label,
  LabelGroup,
  Milestone,
  Priority,
  Project,
  ProjectRef,
  QuestionKind,
  Review,
  Scope,
  SessionAgent,
  SessionRun,
  TestProgress,
  Snapshot,
  Status,
  Task,
  TestingProfile,
  WakeSettings,
  Workspace,
} from "./entities.ts"
import {
  AskRequired,
  HumanOnly,
  Invalid,
  KeyTaken,
  NotFound,
  ProfileFieldLocked,
  ReviewRequired,
  SessionNotWoken,
  SnapshotRequired,
  TaskClaimed,
  VersionConflict,
} from "./errors.ts"
import { StreamedEvent } from "./events.ts"
import { TaskGraph } from "./links.ts"
import { SearchKind, SearchResults } from "./search.ts"
import { TaskStage } from "./stages.ts"
import { AskWaited, DocumentList, Inbox, LabelList, MilestoneDetail, MilestoneList, ProjectContext, TaskDetail, TaskHistory, TaskList, TaskTimeline, Whoami } from "./views.ts"

/**
 * Who is calling, resolved by the server from per-request RPC headers. `agentId`: the session's subagent
 * making the call (CEL-55), when it said so (`x-cello-agent`); absent or null for the session itself.
 * `model` and `effort` (CEL-119): what the caller's last reply in its Claude Code transcript was written
 * with (`claude-opus-5-5`, `high`), read as the request came in; absent or null when unknown.
 */
export class Caller extends Context.Service<Caller, {
  readonly actorId: string
  readonly sessionId: string | null
  readonly agentId?: string | null
  readonly model?: string | null
  readonly effort?: string | null
}>()("cello/Caller") {}

/** What `agent.report` says happened to a subagent. */
export const AgentReportState = Schema.Literals(["started", "launched", "stopped"])
export type AgentReportState = typeof AgentReportState.Type

/**
 * What a hook saw the caller (the session, or with `x-cello-agent` its subagent) do, for `activity.report`.
 * `background` (CEL-133): a tool call it made started background work, a shell run with run_in_background
 * (`backgroundTaskId` in Bash's response) or a Monitor (`taskId`); `id` is the one Claude Code's
 * `background_tasks` lists while it runs, `label` the call in one line ("Bash · bun run test:e2e"), `waits`
 * whether the agent waits for it (a Monitor, a test run): only that work keeps a stopped agent waiting.
 *
 * Test runs (CEL-134): `tests-started` (PreToolUse: a Bash call is about to run a test command, from
 * `cwd`), `tool-finished` (PostToolUse or PostToolUseFailure of that call: a foreground run ended, passed
 * or `failed`), and `turn-ended` (the session's Stop, with the ids of the background work still running,
 * absent when unknown): a run the turn leaves behind has ended, unless it runs in the background.
 */
export const ActivityReport = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("background"), id: Schema.String, label: Schema.String, toolUseId: Schema.NullOr(Schema.String), waits: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("tests-started"), toolUseId: Schema.String, command: Schema.String, cwd: Schema.NullOr(Schema.String) }),
  Schema.Struct({ kind: Schema.Literal("tool-finished"), toolUseId: Schema.String, failed: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("turn-ended"), running: Schema.optionalKey(Schema.Array(Schema.String)) }),
])
export type ActivityReport = typeof ActivityReport.Type

export class CallerMiddleware extends RpcMiddleware.Service<CallerMiddleware, {
  provides: Caller
}>()("cello/CallerMiddleware", { requiredForClient: true }) {}

/** Sent by the CLI on every request. A session of "me", or none, is the human. */
export const IDENTITY_HEADERS = {
  session: "x-cello-session",
  client: "x-cello-client",
  cwd: "x-cello-cwd",
  pid: "x-cello-pid",
  entrypoint: "x-cello-entrypoint",
  /** The terminal app it runs in, from TERM_PROGRAM (CEL-137): `WezTerm`, `iTerm.app`, `vscode`. */
  terminal: "x-cello-terminal",
  /** The session's subagent making the call (CEL-55): its host id, and what it was launched as. */
  agent: "x-cello-agent",
  agentType: "x-cello-agent-type",
  /** The session's permission mode as its host reports it (Claude Code's hooks get `permission_mode`, CEL-92). */
  permissionMode: "x-cello-permission-mode",
  /**
   * Sent by the hooks only (CEL-106): the caller's Claude Code transcript (the session's, or with
   * `x-cello-agent` the subagent's), and its last tool call in one line ("Bash · bun run test").
   */
  transcript: "x-cello-transcript",
  step: "x-cello-step",
} as const

/** The `x-cello-session` value that records the human, whatever agent variables are set. */
export const HUMAN_SESSION = "me"

const commandId = Schema.String
const write = <S extends Schema.Top>(result: S) => Schema.Struct({ result, seq: Schema.NullOr(Schema.Number) })
const neighbors = { before: Schema.optionalKey(Schema.NullOr(Id)), after: Schema.optionalKey(Schema.NullOr(Id)) }

/** A file for a review: an absolute path on the server's machine (the CLI runs on the same one). */
export const EvidenceFile = Schema.Struct({ path: Schema.String, caption: Schema.optionalKey(Schema.String) })
export type EvidenceFile = typeof EvidenceFile.Type
export const EvidenceLink = Schema.Struct({ url: Schema.String, caption: Schema.optionalKey(Schema.String) })
export type EvidenceLink = typeof EvidenceLink.Type

/** An option as an agent writes it; ids are given by the server. */
export const AskOptionInput = Schema.Struct({
  label: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** An image file (an absolute path on this machine), stored with the ask's evidence and shown as the option's thumbnail. */
  image: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
  /** Why it's recommended; required when `recommended` is set. A recommended option comes picked for Lucas. */
  because: Schema.optionalKey(Schema.String),
})
export type AskOptionInput = typeof AskOptionInput.Type

export const AskQuestionInput = Schema.Struct({
  prompt: Schema.String,
  /** Default: "one" with options, "text" without. */
  kind: Schema.optionalKey(QuestionKind),
  options: Schema.optionalKey(Schema.Array(AskOptionInput)),
})
export type AskQuestionInput = typeof AskQuestionInput.Type

/** One question answered: option ids from the ask (several are fine) or None of these, a comment, and screenshots uploaded for it (attachment ids). */
export const AnswerInput = Schema.Struct({
  questionId: Schema.String,
  optionIds: Schema.Array(Schema.String),
  /** "None of these": no option fits; the comment says what instead. */
  none: Schema.optionalKey(Schema.Boolean),
  comment: Schema.optionalKey(Schema.String),
  attachmentIds: Schema.optionalKey(Schema.Array(Id)),
})
export type AnswerInput = typeof AnswerInput.Type

/**
 * What `profile.set` did: the profile now; the fields it changed (set to a new value, or unset); the ones
 * it confirmed (set to the value they had: same value, new source and time); the ones it kept because
 * someone else set them; and, for a detection, the detected fields it cleared because this detection
 * didn't find them (CEL-96).
 */
export const ProfileWrite = Schema.Struct({
  profile: TestingProfile,
  written: Schema.Array(Schema.String),
  confirmed: Schema.Array(Schema.String),
  kept: Schema.Array(Schema.String),
  cleared: Schema.Array(Schema.String),
})
export type ProfileWrite = typeof ProfileWrite.Type

export const CelloRpcs = RpcGroup.make(
  // No scope: the first non-archived workspace by position. Every snapshot lists all non-archived workspaces.
  Rpc.make("snapshot.get", { payload: { scope: Schema.optionalKey(Scope) }, success: Snapshot, error: NotFound }),
  // An event this build can't read (a newer server's, CEL-131) arrives as `unreadable` instead of
  // failing the stream; the server sends exactly the events it always did.
  Rpc.make("events.subscribe", {
    payload: { scope: Scope, afterSeq: Schema.Number },
    success: StreamedEvent,
    error: SnapshotRequired,
    stream: true,
  }),

  Rpc.make("workspace.create", { payload: { commandId, name: Schema.String }, success: write(Workspace), error: Invalid }),
  Rpc.make("workspace.update", {
    payload: { commandId, id: Id, name: Schema.optionalKey(Schema.String) },
    success: write(Workspace),
    error: Schema.Union([NotFound, Invalid]),
  }),

  Rpc.make("project.create", {
    payload: {
      commandId,
      workspaceId: Id,
      name: Schema.String,
      /** Without one, the server picks a free key made from the name. */
      key: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      repoPath: Schema.optionalKey(Schema.String),
      /**
       * Merge after I approve (CEL-143). Left out: on for a project with a repository folder (an agent has
       * somewhere to merge), off without one.
       */
      mergeAfterApproval: Schema.optionalKey(Schema.Boolean),
    },
    success: write(Project),
    error: Schema.Union([NotFound, Invalid, KeyTaken]),
  }),
  Rpc.make("project.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      /** Merge after I approve (CEL-143): only the human changes it (HumanOnly). */
      mergeAfterApproval: Schema.optionalKey(Schema.Boolean),
    },
    success: write(Project),
    error: Schema.Union([NotFound, Invalid, HumanOnly]),
  }),
  Rpc.make("project.archive", { payload: { commandId, id: Id }, success: write(Project), error: NotFound }),
  // A project's testing profile (CEL-89): how to test its repo and collect evidence.
  Rpc.make("profile.get", { payload: { project: ProjectRef }, success: TestingProfile, error: Schema.Union([NotFound, Invalid]) }),
  // Sets and unsets fields in one command. The caller is the source: the human, or an agent, who can't
  // change a field the human set (ProfileFieldLocked). `detected` (`cello init`) is a whole detection: it
  // writes only fields that are unset or were detected before, keeps the rest, takes no `unset`, and clears
  // the fields still marked detected that it doesn't name (no longer found); an empty detection clears nothing.
  Rpc.make("profile.set", {
    payload: {
      commandId,
      project: ProjectRef,
      set: Schema.Array(Schema.Struct({ field: Schema.String, value: Schema.String })),
      unset: Schema.optionalKey(Schema.Array(Schema.String)),
      detected: Schema.optionalKey(Schema.Boolean),
    },
    success: write(ProfileWrite),
    error: Schema.Union([NotFound, Invalid, ProfileFieldLocked]),
  }),

  Rpc.make("status.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      hidden: Schema.optionalKey(Schema.Boolean),
      ...neighbors,
    },
    success: write(Status),
    error: Schema.Union([NotFound, Invalid]),
  }),

  // A label is made in one project (CEL-80); its name must be free there, in any case, archived labels included.
  Rpc.make("label.create", {
    payload: { commandId, projectId: Id, name: Schema.String, color: Schema.String, group: Schema.optionalKey(LabelGroup) },
    success: write(Label),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("label.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      color: Schema.optionalKey(Schema.String),
      group: Schema.optionalKey(LabelGroup),
    },
    success: write(Label),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // Archiving hides a label everywhere (cards, pickers, `cello context`) and it can't be added to a task any more;
  // tasks keep the link, so their history still names it. Its name stays taken.
  Rpc.make("label.archive", { payload: { commandId, id: Id }, success: write(Label), error: NotFound }),

  // Milestones (CEL-113): one project's goals, in the order the human sets. A name must be free in the
  // project, in any case; a new one goes last. `before`/`after` are neighbor milestone ids to move it
  // between. Closing and reopening are the human's only (HumanOnly), like deciding a review.
  Rpc.make("milestone.create", {
    payload: {
      commandId,
      projectId: Id,
      name: Schema.String,
      goal: Schema.optionalKey(Schema.String),
      targetDate: Schema.optionalKey(Schema.NullOr(DueDate)),
    },
    success: write(Milestone),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("milestone.update", {
    payload: {
      commandId,
      id: Id,
      name: Schema.optionalKey(Schema.String),
      goal: Schema.optionalKey(Schema.String),
      targetDate: Schema.optionalKey(Schema.NullOr(DueDate)),
      ...neighbors,
    },
    success: write(Milestone),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("milestone.close", { payload: { commandId, id: Id }, success: write(Milestone), error: Schema.Union([NotFound, HumanOnly]) }),
  Rpc.make("milestone.reopen", { payload: { commandId, id: Id }, success: write(Milestone), error: Schema.Union([NotFound, HumanOnly]) }),
  Rpc.make("milestone.list", { payload: { project: ProjectRef }, success: MilestoneList, error: Schema.Union([NotFound, Invalid]) }),
  // One milestone by name (any case), with its tasks.
  Rpc.make("milestone.get", { payload: { project: ProjectRef, name: Schema.String }, success: MilestoneDetail, error: Schema.Union([NotFound, Invalid]) }),

  Rpc.make("task.create", {
    payload: {
      commandId,
      projectId: Id,
      title: Schema.String,
      description: Schema.optionalKey(Schema.String),
      statusId: Schema.optionalKey(Id),
      priority: Schema.optionalKey(Priority),
      labelIds: Schema.optionalKey(Schema.Array(Id)),
      /** An open milestone of the same project (CEL-113). */
      milestoneId: Schema.optionalKey(Schema.NullOr(Id)),
      dueDate: Schema.optionalKey(Schema.NullOr(DueDate)),
      parentId: Schema.optionalKey(Schema.NullOr(Id)),
      ...neighbors,
    },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("task.update", {
    payload: {
      commandId,
      id: Id,
      expectedVersion: Schema.Number,
      title: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
      priority: Schema.optionalKey(Priority),
      dueDate: Schema.optionalKey(Schema.NullOr(DueDate)),
      parentId: Schema.optionalKey(Schema.NullOr(Id)),
    },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, VersionConflict]),
  }),
  // An agent can't move a task into In Review without an open review (ReviewRequired); the human can.
  // No one moves a task into Needs input (AskRequired: an agent's `ask.create` does that). Moving a task
  // out of Needs input withdraws its open ask.
  Rpc.make("task.move", {
    payload: { commandId, id: Id, expectedVersion: Schema.optionalKey(Schema.Number), statusId: Id, ...neighbors },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, VersionConflict, ReviewRequired, AskRequired]),
  }),
  Rpc.make("task.setLabels", {
    payload: { commandId, id: Id, add: Schema.Array(Id), remove: Schema.Array(Id) },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // At most one milestone per task (CEL-113); null takes it out. Only an open milestone of the task's
  // own project; agents may assign too. It doesn't end a claim: it's planning, not taking the work over.
  Rpc.make("task.setMilestone", {
    payload: { commandId, id: Id, milestoneId: Schema.NullOr(Id) },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("task.archive", { payload: { commandId, id: Id }, success: write(Task), error: NotFound }),
  Rpc.make("task.unarchive", { payload: { commandId, id: Id }, success: write(Task), error: NotFound }),
  Rpc.make("task.history", { payload: { id: Id }, success: TaskHistory, error: NotFound }),
  // Every run of every subagent on the task, and the builds that name it (CEL-160): what the comment thread
  // shows between comments. Read-only; an older server doesn't have it, and a board shows no runs then.
  Rpc.make("task.timeline", { payload: { id: Id }, success: TaskTimeline, error: NotFound }),

  // For the CLI. Tasks are named by key ("CEL-3"); projects by key or repository folder.
  Rpc.make("whoami", { payload: { project: ProjectRef }, success: Whoami }),
  Rpc.make("context", { payload: { project: ProjectRef }, success: ProjectContext, error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("task.list", {
    payload: {
      project: ProjectRef,
      status: Schema.optionalKey(Schema.String),
      label: Schema.optionalKey(Schema.String),
      /** A milestone by name (any case), or "none" for tasks without one (CEL-113). */
      milestone: Schema.optionalKey(Schema.String),
      mine: Schema.optionalKey(Schema.Boolean),
    },
    success: TaskList,
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("task.get", { payload: { key: Schema.String }, success: TaskDetail, error: NotFound }),
  // The project's labels, archived ones too, with how many of its tasks carry each.
  Rpc.make("label.list", { payload: { project: ProjectRef }, success: LabelList, error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("task.claim", {
    payload: { commandId, key: Schema.String },
    success: write(Task),
    error: Schema.Union([NotFound, TaskClaimed]),
  }),
  Rpc.make("task.release", {
    payload: { commandId, key: Schema.String },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // Where a task is inside In Progress (CEL-35); null clears it. The claim holder or the human; only
  // while the task is in In Progress.
  Rpc.make("task.stage", {
    payload: { commandId, key: Schema.String, stage: Schema.NullOr(TaskStage) },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // `cello task done` (CEL-143): the session holding the claim of a task the human approved in a project
  // that merges after approval (In Review, Approved · merging) finishes it once merged: the task moves to
  // the first completed status (Done) and the claim ends. Refused for anyone else, and for a task that
  // isn't approved.
  Rpc.make("task.done", {
    payload: { commandId, key: Schema.String },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),

  // The caller's inbox (CEL-15): the human's comments on tasks its session claimed. Takes the new items
  // and marks them read in one step, so each is handed over once, even to takers running at the same
  // time; `unreadOnly` leaves out the ones read before. No commandId (nobody retries it), but each
  // comment it hands over writes a `comment.delivered` event, so Lucas sees the receipt (CEL-76). `via`
  // says who is taking: the hooks send `hook`; `cello inbox` leaves it out (`inbox`). (`context` shows
  // new items without taking them.)
  Rpc.make("inbox.take", {
    payload: { unreadOnly: Schema.optionalKey(Schema.Boolean), via: Schema.optionalKey(Schema.Literals(["hook", "inbox"])) },
    success: Inbox,
  }),
  // Blocks until the caller has at least one new item, then takes them as `inbox.take` with `unreadOnly`
  // does (CEL-74: `cello inbox --wait`, so an idle agent session wakes on a comment). Returns at once
  // when items are waiting, and for the human. Items a live `ask.wait` is handing over are left to it.
  // While it's open the session counts as waiting (`session.waiting`, CEL-76).
  Rpc.make("inbox.wait", { payload: {}, success: Inbox }),

  // A subagent of the caller's session (CEL-55), as Claude Code's hooks see it: `started` (SubagentStart),
  // `launched` (the parent's Agent tool returned its id, with the launch's description and prompt, which
  // name the task) or `stopped` (SubagentStop). Presence bookkeeping like a check-in: no commandId; boards
  // hear it as `agent.seen`. The human, or a session-less call, changes nothing.
  Rpc.make("agent.report", {
    payload: {
      agentId: Schema.String,
      agentType: Schema.NullOr(Schema.String),
      state: AgentReportState,
      description: Schema.optionalKey(Schema.String),
      prompt: Schema.optionalKey(Schema.String),
      /** The subagent's own transcript, as the hook knows it (CEL-106): its log is read from there. */
      transcriptPath: Schema.optionalKey(Schema.String),
      /**
       * On `stopped` (CEL-133): the ids of the session's background work still running, from SubagentStop's
       * `background_tasks`. One the agent started itself keeps it waiting instead of finished. Absent (an
       * older Claude Code) means unknown: the stop finishes it.
       */
      running: Schema.optionalKey(Schema.Array(Schema.String)),
      /**
       * On `stopped` (CEL-160): the start of the subagent's last reply (SubagentStop's
       * `last_assistant_message`, cut to 500 characters). Only a reviewer's verdict is read from it
       * (`verdictOf`); the text itself is never stored.
       */
      lastMessage: Schema.optionalKey(Schema.String),
    },
    success: Schema.NullOr(SessionAgent),
  }),

  // What a hook saw the caller do (CEL-133): presence bookkeeping like `agent.report`, no commandId. The
  // human, or a session-less call, changes nothing.
  Rpc.make("activity.report", { payload: { report: ActivityReport }, success: Schema.Void }),

  // A test runner's progress (CEL-134), from `cello test progress` in the agent's shell: it carries the
  // session but not which subagent runs it, so the run is the session's (or one of its subagents') that a
  // tool call started from the same folder as `cwd` (one inside the other), else its only running one.
  // `matched` says whether a run took it. The human, or no running run, changes nothing.
  Rpc.make("tests.progress", { payload: { cwd: Schema.String, progress: TestProgress }, success: Schema.Struct({ matched: Schema.Boolean }) }),

  // An agent's live log (CEL-106): the session's own transcript, one of its subagents' (`agentId`), or one
  // of its woken runs' logs (`runId`, CEL-92), as steps, then new steps as they're written, while the
  // stream is open. Read only from a path a hook reported (transcripts: inside Claude Code's projects/
  // folder; runs: inside the runs folder); never stored. Keys and tokens are masked unless the human asks
  // with `reveal` (an agent's `reveal` is ignored).
  Rpc.make("agent.log", {
    payload: {
      sessionId: Id,
      agentId: Schema.optionalKey(Schema.String),
      runId: Schema.optionalKey(Id),
      reveal: Schema.optionalKey(Schema.Boolean),
    },
    success: LogUpdate,
    error: NotFound,
    stream: true,
  }),

  // Review packets. `review.submit` copies the files (absolute paths on this machine) into the data
  // folder and moves the task to In Review, in one command. Only the human approves or sends back, or an
  // agent passes on their approval from chat (`review.relayApproval`).
  Rpc.make("review.submit", {
    payload: {
      commandId,
      key: Schema.String,
      summary: Schema.String,
      steps: Schema.Array(Schema.String),
      files: Schema.Array(EvidenceFile),
      links: Schema.Array(EvidenceLink),
    },
    success: write(Schema.Struct({ review: Review, task: Task })),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // With `attachmentIds` (screenshots pasted into the Review page's box, CEL-73), they and the note go in
  // a comment in the same command, and the approval carries no note.
  Rpc.make("review.approve", {
    payload: { commandId, key: Schema.String, note: Schema.optionalKey(Schema.String), attachmentIds: Schema.optionalKey(Schema.Array(Id)) },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, HumanOnly]),
  }),
  // An agent passes on the human's approval from its chat (CEL-169): does what Approve does, stored as the
  // human's, relayed by the calling session, with their words (`quote`) as the note and as a comment.
  // Only the session holding the claim, never a subagent, on a task with a packet waiting.
  Rpc.make("review.relayApproval", {
    payload: { commandId, key: Schema.String, quote: Schema.String },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // The note becomes a comment; `attachmentIds`: screenshots pasted into the Review page's box with it (CEL-73).
  Rpc.make("review.sendBack", {
    payload: { commandId, key: Schema.String, note: Schema.String, attachmentIds: Schema.optionalKey(Schema.Array(Id)) },
    success: write(Task),
    error: Schema.Union([NotFound, Invalid, HumanOnly]),
  }),
  // Every review of a task, open and decided, oldest first.
  Rpc.make("review.list", { payload: { taskId: Id }, success: Schema.Array(Review), error: NotFound }),

  // Needs input (CEL-47). `ask.create` copies the evidence (absolute paths on this machine) into the
  // data folder and moves the task to Needs input, in one command; asking again replaces the open ask.
  // Only the human answers: every question, with valid option ids; the task goes back to In Progress
  // and the answers wait in the asking session's inbox. Lucas's pasted screenshots are uploaded first
  // (POST /asks/<id>/uploads) and referenced by id.
  Rpc.make("ask.create", {
    payload: {
      commandId,
      key: Schema.String,
      title: Schema.String,
      intro: Schema.optionalKey(Schema.String),
      questions: Schema.Array(AskQuestionInput),
      files: Schema.Array(EvidenceFile),
      links: Schema.Array(EvidenceLink),
    },
    success: write(Schema.Struct({ ask: Ask, task: Task })),
    error: Schema.Union([NotFound, Invalid, TaskClaimed]),
  }),
  Rpc.make("ask.answer", {
    payload: {
      commandId,
      askId: Id,
      answers: Schema.Array(AnswerInput),
      note: Schema.optionalKey(Schema.String),
      noteAttachmentIds: Schema.optionalKey(Schema.Array(Id)),
    },
    success: write(Schema.Struct({ ask: Ask, task: Task })),
    error: Schema.Union([NotFound, Invalid, HumanOnly]),
  }),
  // The asking agent changed its mind: the task returns to In Progress. Only the claim holder asks or
  // withdraws (TaskClaimed otherwise); the human answers, and withdraws by moving the card.
  Rpc.make("ask.withdraw", {
    payload: { commandId, key: Schema.String },
    success: write(Schema.Struct({ ask: Ask, task: Task })),
    error: Schema.Union([NotFound, Invalid, TaskClaimed]),
  }),
  // The task's latest ask, open or not.
  Rpc.make("ask.get", { payload: { key: Schema.String }, success: Ask, error: NotFound }),
  // Every ask of a task, oldest first.
  Rpc.make("ask.list", { payload: { taskId: Id }, success: Schema.Array(Ask), error: NotFound }),
  // Waits until the task's latest ask is answered or withdrawn, then returns it (at once when it
  // already is). Hands the answers over: the caller's inbox item for them is taken (marked read) by
  // this wait, so the hook doesn't deliver them a second time; when the hook or `cello inbox` took them
  // first (a restart dropped the wait for a moment), `alreadyDelivered` says how and when (CEL-78). A
  // retry with the same `commandId` (a reconnecting CLI) gets what the first call got, so a reply lost
  // to a restart never loses the answers.
  Rpc.make("ask.wait", {
    payload: { key: Schema.String, commandId: Schema.optionalKey(commandId) },
    success: AskWaited,
    error: NotFound,
  }),

  // Documents (docs, specs, pages). `document.publish` creates a page or saves a new version of one:
  // the same slug, else the same source file, updates it. `files` are absolute paths on this machine
  // (the CLI runs on the same one), copied into the data folder; links in the body that point at them
  // are rewritten to `/attachments/<id>`. Republishing what's already there changes nothing (seq null).
  Rpc.make("document.publish", {
    payload: {
      commandId,
      project: ProjectRef,
      body: Schema.String,
      /** Default: the document's kind, or "page" for a new one. */
      kind: Schema.optionalKey(DocumentKind),
      slug: Schema.optionalKey(Schema.String),
      /** Default: the frontmatter `title:`, the first `# heading`, or the source file's name. */
      title: Schema.optionalKey(Schema.String),
      /** Default: the frontmatter `summary:`, else the first paragraph. */
      summary: Schema.optionalKey(Schema.String),
      /** The markdown file's absolute path: republishing it updates the same page; relative links resolve from it. */
      sourcePath: Schema.optionalKey(Schema.String),
      /** Tasks to link the document to ("CEL-12"); links are only ever added. */
      taskKeys: Schema.optionalKey(Schema.Array(Schema.String)),
      files: Schema.optionalKey(Schema.Array(Schema.String)),
    },
    success: write(Document),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // The latest version, or an older one (its kind, title, summary and body, and its number in `version`).
  Rpc.make("document.get", {
    payload: { project: ProjectRef, slug: Schema.String, version: Schema.optionalKey(Schema.Number) },
    success: Document,
    error: Schema.Union([NotFound, Invalid]),
  }),
  // A project's documents that aren't archived, newest first.
  Rpc.make("document.list", {
    payload: { project: ProjectRef, kind: Schema.optionalKey(DocumentKind) },
    success: DocumentList,
    error: Schema.Union([NotFound, Invalid]),
  }),
  // Every version of a document, newest first.
  Rpc.make("document.history", { payload: { id: Id }, success: Schema.Array(DocumentVersion), error: NotFound }),
  Rpc.make("document.archive", {
    payload: { commandId, project: ProjectRef, slug: Schema.String },
    success: write(DocumentSummary),
    error: Schema.Union([NotFound, Invalid]),
  }),

  // Backups of the data folder (database and assets). `backup.create` takes a manual one now and
  // prunes old ones; `backup.list` is newest first. Restoring happens offline, in the CLI.
  Rpc.make("backup.create", { payload: {}, success: Backup }),
  Rpc.make("backup.list", { payload: {}, success: Schema.Array(Backup) }),

  // The server's build (CEL-37): version, commit, start time and the web app it serves. A tab asks on
  // every (re)connect and offers a reload when the web build differs from the one it loaded.
  Rpc.make("server.build", { payload: {}, success: ServerBuild }),
  // Every build the server has run (CEL-50), newest first, a page at a time: `before` is the previous
  // page's `next` (a build number); `limit` defaults to 50, at most 200.
  Rpc.make("builds.list", {
    payload: { before: Schema.optionalKey(Schema.Number), limit: Schema.optionalKey(Schema.Number) },
    success: BuildPage,
    error: Invalid,
  }),

  // Search (CEL-11, CEL-43): tasks (key, title, description), comments, review packets and documents
  // through one SQLite FTS5 index kept current in the same transaction as each change, plus project and
  // label names. `workspaceId` searches a workspace (the ⌘K bar); otherwise `project` searches one
  // project (`cello search`). A task key ("CEL-15") jumps to it and finds what mentions it; words match
  // the start of words, stemmed ("videos" finds "video"), all of them required. `limit`: hits per kind,
  // 5 by default, at most 50.
  Rpc.make("search.query", {
    payload: {
      query: Schema.String,
      workspaceId: Schema.optionalKey(Id),
      project: Schema.optionalKey(ProjectRef),
      kinds: Schema.optionalKey(Schema.Array(SearchKind)),
      limit: Schema.optionalKey(Schema.Number),
    },
    success: SearchResults,
    error: Schema.Union([NotFound, Invalid]),
  }),

  // What a task is linked to (CEL-215): its parent and subtasks, the pages, questions and review packets
  // on it, a packet's PR links, and every task, comment, packet, question or page that names its key
  // (`CEL-15`), as nodes and edges for `cello related` and the graph view. `key` is a task key; `depth` is
  // 1 (default) or 2 steps out; anything else is Invalid. At most 200 nodes (`truncated` says so).
  Rpc.make("task.related", {
    payload: { key: Schema.String, depth: Schema.optionalKey(Schema.Number) },
    success: TaskGraph,
    error: Schema.Union([NotFound, Invalid]),
  }),

  // Waking sessions (CEL-92). A project's settings: waking on or off (off by default) and the cap of
  // wakes per task per hour; only the human changes them.
  Rpc.make("wake.settings", { payload: { project: ProjectRef }, success: WakeSettings, error: Schema.Union([NotFound, Invalid]) }),
  Rpc.make("wake.setSettings", {
    payload: { commandId, project: ProjectRef, enabled: Schema.optionalKey(Schema.Boolean), capPerHour: Schema.optionalKey(Schema.Number) },
    success: write(WakeSettings),
    error: Schema.Union([NotFound, Invalid, HumanOnly]),
  }),
  // `cello sessions wake <session|KEY-n>`: wakes the session now (for a key, the task's claim holder) with
  // the same checks as a wake one of Lucas's actions starts, minus the 30 s wait. SessionNotWoken says why not.
  // A wake already due for the task runs now instead, for what Lucas did (the board's Wake now, CEL-136).
  Rpc.make("session.wake", {
    payload: { commandId, session: Schema.optionalKey(Schema.String), key: Schema.optionalKey(Schema.String) },
    success: write(SessionRun),
    error: Schema.Union([NotFound, Invalid, SessionNotWoken]),
  }),
  // Lucas's "Don't wake" on a wake that's due: it's called off (`session.not_woken`, cancelled). False when none was due.
  Rpc.make("session.cancelWake", { payload: { commandId, taskId: Id }, success: write(Schema.Boolean), error: NotFound }),
  // The card's Stop: ends a woken run (SIGTERM to its process group). False when it had already ended.
  Rpc.make("session.stopRun", { payload: { commandId, runId: Id }, success: write(Schema.Boolean), error: NotFound }),
  // `cello sessions orchestrate on|off` (CEL-124): the calling agent session goes into orchestrate mode or
  // out of it; the event goes to `project`'s board. The human has no session to put in it (Invalid).
  Rpc.make("session.orchestrate", {
    payload: { commandId, project: ProjectRef, on: Schema.Boolean },
    success: write(AgentSession),
    error: Schema.Union([NotFound, Invalid]),
  }),
  // A session's woken runs, newest first, each with its log file (`cello sessions runs`).
  Rpc.make("session.runs", {
    payload: { session: Schema.String },
    success: Schema.Struct({ session: Schema.String, runs: Schema.Array(Schema.Struct({ run: SessionRun, log: Schema.String })) }),
    error: Schema.Union([NotFound, Invalid]),
  }),

  Rpc.make("comment.list", { payload: { taskId: Id }, success: Schema.Array(Comment), error: NotFound }),
  // Screenshots in comments (CEL-73): Lucas's are uploaded while he writes (POST /tasks/<id>/uploads)
  // and sent by id (`attachmentIds`); an agent's are image files on this machine (`files`, absolute
  // paths), copied into the data folder. The body may be empty when the comment carries a screenshot.
  Rpc.make("comment.add", {
    payload: {
      commandId,
      taskId: Id,
      body: Schema.String,
      attachmentIds: Schema.optionalKey(Schema.Array(Id)),
      files: Schema.optionalKey(Schema.Array(EvidenceFile)),
    },
    success: write(Comment),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("comment.edit", {
    payload: { commandId, id: Id, body: Schema.String },
    success: write(Comment),
    error: Schema.Union([NotFound, Invalid]),
  }),
  Rpc.make("comment.delete", { payload: { commandId, id: Id }, success: write(Comment), error: NotFound }),
  // An emoji reaction on a comment (CEL-77): `on` adds the caller's reaction with that emoji, false
  // removes it; either is a no-op (no event) when it's already so. Returns the comment with its reactions.
  Rpc.make("comment.react", {
    payload: { commandId, commentId: Id, emoji: Schema.String, on: Schema.Boolean },
    success: write(Comment),
    error: Schema.Union([NotFound, Invalid]),
  }),
).middleware(CallerMiddleware)

export type CelloRpcs = typeof CelloRpcs
