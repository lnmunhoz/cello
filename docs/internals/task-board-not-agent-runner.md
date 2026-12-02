---
title: Cello is a task board, not an agent runner
summary: Decision from CEL-230 (2026-11-30). Cello keeps project management and drops everything that managed agents, because other tools do that. Lists what is deleted and kept, and the consequences. Old rows stay readable and no migration deletes data.
---

# Cello is a task board, not an agent runner (CEL-230)

Decisions from CEL-230 (Nov 30), the first task of the milestone "Back to a task board" (CEL-230 to CEL-235).

## Context

Lucas: "in the beginning I was a little bit trying to solve too many problems like the problem of managing multiple agents ... now I want to like make this much more simple ... I should use other harness tool for that ... what I want to keep it is more like of the project management stuff ... I don't want the agents to have like an integration that is gonna force me to use that".

Cello had grown a second product next to the board. It tracked agent sessions, woke them, handed them comments through hooks, asked them questions, collected review packets and guarded their edits. Other harnesses, such as T3 Code, already do that work.

## Decision

Cello is a local task board for one developer. Agents and scripts can use it through the `cello` CLI. Nothing in Cello requires, installs or enforces that. An agent uses Cello only when a repository's AGENTS.md says so, in the owner's own words.

## Deleted

- All Claude Code integration: `cello hook`, `cello install claude`, `cello uninstall claude`, the claim guard on edits, comment delivery hooks, the SubagentStart context, the AskUserQuestion denial, the artifact guard, the Claude plugin (`/cello:orchestrate`, `/cello:brainstorm`, the `cello` skill, the `cello:builder` and `cello:reviewer` agents) and its refresh on every command. Cello chat (CEL-153, added later) drives the user's own Claude Code through the Agent SDK as the board's assistant: a board client with board tools and the MCP servers the user switches on for it, not an agent runner and not an integration agents need ([chat-agent.md](chat-agent.md)).
- Waking sessions, the inbox (`cello inbox`), agent transcript logs and the Agents page, agent sessions and presence tracking, "which model wrote it", and test-run tracking (`cello test progress`).
- Asks and the Needs input flow (`cello task ask`, answers, `cello wait`), review packets (`submit`, `approve`, `done`, send back), the Review page and merge after approval.
- Claims and stages. Nobody holds a task and there is no assignee. The board column is a task's only state.
- `cello profile`, `cello whoami`, `cello sessions`, `cello agents` and the AGENTS.md section writer (`cello init --agents-md`).
- `LIFECYCLE.md`, `docs/feature-lifecycle.md` and the `.claude/agents/cello-*.md` files.

Other tasks in the milestone delete the code. This task changes the docs.

## Kept

- Workspaces, projects, tasks, comments, reactions, labels, milestones, search and related tasks.
- The Docs section: pages, specs, docs and their attachments (`cello doc publish`, `cello open`).
- The Electron desktop app and its built-in browser panel.
- Live updates, and the cursor and move animation for every CLI change.
- `cello context`, trimmed to the project, columns, labels and open milestones, and `cello guide` as a short CLI reference.
- In Review and Needs input as plain columns on the existing board. New workspaces start with Backlog, Todo, In Progress, Done and Canceled. CEL-234 adds custom columns: add, rename, recolour, reorder, hide and delete per workspace, each with a kind (Not started, Active, Done, Canceled). Deleting a column asks where its tasks go.

## Source on every change

Each change records a **source**: "You" for a change made on the board, or the tool that called the CLI ("Claude Code · T3 Code", "Claude Code · Terminal", "Codex", else "CLI"). The board shows one cursor per source.

## Why

- Managing agents is a different problem from managing a project, and other harnesses solve it. Cello does not need to compete.
- A board that agents must be wired into is a board Lucas has to keep wired. The hooks, the plugin and its refresh caused drift: an old plugin kept running next to a newer `cello` (CEL-214).
- A smaller product is easier to keep correct. Every removed feature also removes its tests, its docs and its edge cases.

## Consequences

- **No per-conversation attribution.** A card says which tool changed it, not which conversation. Two Claude Code sessions in the same tool share one cursor.
- **Old rows stay.** Events, sessions, claims, asks and review packets already on the live board stay readable. No migration deletes data.
- **No generated agent setup.** Nothing writes into a repository's AGENTS.md or a user's Claude settings. Lucas writes the lines himself.
- **Local setup to clean by hand.** Lucas's machine has the plugin turned on in the local Claude settings of this repository and of ThaiLookup; those entries come out before this build is deployed. No `cello hook` entries were installed when the commands were removed (checked 2026-11-30). A machine that still has them gets a hook error on every tool call, since `cello hook` no longer exists: remove the entries from its Claude settings.
- **Docs owned by other tasks.** `docs/cli.md`, `docs/claude-plugin.md` and the older `docs/internals/` files still describe removed features until those tasks land. They are history.
