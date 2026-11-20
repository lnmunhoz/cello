---
title: The Claude Code plugin, and the orchestrator thread
summary: How Cello teaches Claude Code to work with the board. `cello install claude` turns on a plugin that gives a session /cello:orchestrate (run tasks the way the repo's LIFECYCLE.md says), /cello:brainstorm (file ideas on the board, no code), the cello skill and two generic agents. What each piece does, where a project's own lifecycle lives, how it gets installed and updated, and how to change it.
---

## The short version

**`cello install claude` turns on a Claude Code plugin called `cello`, once, for every project on the machine.** A new Claude Code session in a Cello project knows how to work with the board without being told: it has commands you type, a skill it loads by itself, and two agents the orchestrator can start.

| Piece | Who uses it | What it does |
| --- | --- | --- |
| **`/cello:orchestrate [keys, or a goal]`** | You, at the start of a thread | Makes the thread the **orchestrator**: it reads the repo's `LIFECYCLE.md`, hands the work to agents the way it says, and doesn't write the feature code itself |
| **`/cello:brainstorm [a first idea]`** | You, when you want to talk ideas through | A planning-only thread: each idea is searched on the board, added to the tasks that already cover it in your words, or filed as a new task, linked to related ones and put in a milestone. No code, no claims |
| **The `cello` skill** | Claude, by itself, in a Cello repo | The board's rules in a few lines, and "read `cello guide`" |
| **`cello:builder`** | The orchestrator, when `LIFECYCLE.md` names it | Builds one task test first, where the brief says (its own worktree, or the main checkout), never pushes |
| **`cello:reviewer`** | The orchestrator, when `LIFECYCLE.md` names it | Reads the change (a branch's diff, or the working-tree diff of the task's files) and the task text, never the builder's report, and gives a verdict |

It's installed **once for every project** (in `~/.claude/settings.json`), and what is per project is only whether a repo is a Cello project (`cello init`), its own `LIFECYCLE.md` and its own agents. In a repo that isn't a Cello project the skill and `/cello:orchestrate` say to stay out (the cost there is their descriptions, about 300 tokens, and the hooks do nothing). `cello install claude --local` turns it on for one project only (see [the decision](internals/claude-plugin-scope.md)).

## Each project has its own lifecycle: LIFECYCLE.md

**How a task goes from Todo to Done is the project's, not the plugin's** (CEL-168). Cello builds each task in a worktree and merges the branch after the human approves; ThaiLookup works on `develop` in the main checkout and commits only after they approve. And within one repo, a one-line fix shouldn't go through the same steps as a feature. So each repo writes its flows in **`LIFECYCLE.md` at its root**: a few named **workflows**, one per kind of task, and the parts they share:

| Section | What it says |
| --- | --- |
| **Workflows** | One per kind of task (`feature`, `fix`, `docs`, `data`…): when to use it, its steps in order, the stage and agent of each, where you approve before the next one |
| **Agents** | Who runs each step: the repo's own agents (`.claude/agents/`) or the plugin's `cello:builder` and `cello:reviewer`, with model and effort |
| **Where agents work** | A worktree per task on its own branch, or the main checkout shared with other sessions |
| **How work lands** | A merge, a PR, or a commit straight to a branch; what's never done |
| **After it lands** | Tests, deploys, migrations, and which wait for your yes |
| **Releases** | How and when one goes out |

**The orchestrator picks the workflow per task** from each one's "Use it when" line, and comments which and why on the card ("Workflow: `small`, because it's a docs fix"). Reply with another workflow's name to change it; when none fits, it asks you on the card. Cello's own [LIFECYCLE.md](../LIFECYCLE.md) has two: `feature` (planner, your plan approval, builder, reviewers) and `small` (docs or a one-line fix, made directly). The template lives in the plugin's `commands/orchestrate.md`.

**The plugin keeps only the board's mechanics**, the same in every project: orchestrate mode, claims, stages, asking on the card, comments and the inbox, `cello task submit` and `cello task done`. **When** work lands is still the project's "Merge after I approve" setting; `LIFECYCLE.md` says **how**.

## What an orchestrator thread does

You type `/cello:orchestrate CEL-12 CEL-14`, or a goal like `/cello:orchestrate export the board as CSV`. From then on, that thread runs the work instead of doing it.

```mermaid
flowchart TD
    A["You type /cello:orchestrate<br/>with task keys, or a goal"] --> B{"LIFECYCLE.md<br/>at the repo root?"}
    B -->|no| D["① Draft one from the repo<br/>a few workflows, from AGENTS.md, branches, CI,<br/>cello context, .claude/agents/; guesses marked"]
    D --> Q["Ask you on the card<br/>Use this lifecycle? Use it / Change it"]
    Q -->|Change it| D
    Q -->|Use it| W["Write LIFECYCLE.md<br/>uncommitted, lands with the first task"]
    W --> C
    B -->|yes| C["② Get the tasks ready<br/>cello context · tasks from the goal · claim each"]
    C --> P["③ Pick each task's workflow<br/>feature, fix, docs…<br/>say which and why on the card"]
    P --> S["④ That workflow's steps, in order<br/>its agents, where LIFECYCLE.md says they work<br/>cello task stage at each"]
    S --> M{"Merge after I approve?"}
    M -->|off| L1["Land it as LIFECYCLE.md says<br/>then submit"]
    M -->|on| L2["Submit, wait for your Approve<br/>then land it, cello task done"]
```

The rules it follows for the whole run:

- **It doesn't write the feature itself.** It writes briefs, starts agents, reads their reports, lands the work and submits. Only tiny changes (docs, a one-line fix) it makes directly.
- **It follows `LIFECYCLE.md`, one workflow per task, and never guesses one.** Without the file it drafts it from the repo and asks you on the card before running any task. When the file looks out of date, it asks before changing it.
- **Independent tasks run at the same time; tasks that touch the same files run one after another.** Each agent's brief says what the others are changing, so they stay out of each other's files. In a shared checkout no two agents edit the same file.
- **The card always says where the work is**, through `cello task stage`. Submitting clears it.
- **Your decisions are asked on the card**, never in the terminal. Your comments reach the thread by themselves through the hooks, and it answers on the card.
- **The claim belongs to the orchestrator.** Subagents run inside its session, so builders and reviewers never claim, comment, stage, submit or read the inbox.

In this repo, the path is *How a feature is built, end to end*, written as instructions in LIFECYCLE.md.

### Why there's no /cello:work any more

It did one task in the thread, with the steps written into the command: a second copy of the lifecycle that couldn't follow a project's `LIFECYCLE.md`, and the human never used it. It was removed in CEL-168; installing a newer `cello` deletes it from the plugin folder. A session doing one task by itself follows the `cello` skill and `LIFECYCLE.md`.

## How it gets installed

```mermaid
flowchart TD
    A["cello install claude<br/>(or cello init --hooks)"] --> B["① Check the user's settings file<br/>bad JSON, or another marketplace called cello: refuse, write nothing"]
    B --> C["② Write the plugin's files<br/>~/.local/share/cello/claude-plugin<br/>only what changed"]
    C --> D["③ Add two entries to ~/.claude/settings.json<br/>the folder as a marketplace · cello@cello turned on<br/>with the hooks, formatting kept, old file as .bak"]
    D --> F["④ Take Cello's own entries out of the older<br/>per-project copies: this repo's and every board project's<br/>.claude/settings.local.json, a copy kept outside the repo"]
    F --> E["⑤ A new Claude Code session<br/>loads the plugin from the folder, no prompt"]
```

- **The files live in a folder of Cello's own:** `$XDG_DATA_HOME/cello/claude-plugin`, by default `~/.local/share/cello/claude-plugin`. Never in the repo, never in `~/.cello`.
- **Turning it on is two entries in the settings file** the hooks use (`~/.claude/settings.json`, which every project reads): `extraKnownMarketplaces.cello` points at that folder, and `enabledPlugins["cello@cello"]` is `true`. Before CEL-214 they went into each project's `.claude/settings.local.json`; installing again takes them out of there (a `"cello@cello": false` stays, since that's you turning it off in that repo).
- **Cello writes those entries itself instead of running `claude plugin install`.** The `claude` command works too, but it rewrites the whole settings file every time, losing its formatting and keeping no backup. The catch: `claude plugin list` doesn't show the plugin. `claude plugin details cello@cello` does.
- **Safe to run again:** nothing changes when it's already there. A plugin you turned off (`"cello@cello": false`) stays off.
- **`--local`** puts both entries in this project's `.claude/settings.local.json` instead, for Cello in one project only; it's refused once the user's file has Cello's hooks.
- **`--shared`** puts only the on-switch in the committed `.claude/settings.json`. The folder path stays in your git-ignored local file, since it only exists on your machine.
- **`cello uninstall claude`** removes both entries with the hooks. The folder stays, because other projects may still use it.

## Updating it

**A new `cello` carries a new plugin, and brings it up to date itself.** The plugin's files are built into the binary, and every command of a compiled `cello` (the hooks too) checks the plugin folder first and rewrites what's older than that build (an older version, or a missing file), silently; a folder of the same version with other text is left alone, so a dev build and the release don't undo each other. A release's deploy ends with `cello service restart`, run by the new binary, so the folder is current the moment the release goes live, before any new session reads it. Nothing is run by hand, and every project gets the update at once. It only ever updates a folder `cello install claude` wrote, never downgrades one that's a newer version, never writes a settings file, and never runs from source (tests, worktree dev runs). See [the decision](internals/claude-plugin-scope.md).

Don't edit the files in that folder: the next install puts Cello's text back. For commands or skills of your own, use the project's `.claude/commands/` or `.claude/skills/`.

## Changing the plugin (for whoever works on Cello)

```mermaid
flowchart TD
    A["Edit the source<br/>apps/cli/claude-plugin/cello/…"] --> B["bun run docs:cli<br/>regenerates apps/cli/src/claudePluginFiles.ts"]
    B --> C["Tests<br/>claudePlugin.test.ts fails if the generated file<br/>and the folder differ"]
    C --> D["claude plugin validate --strict apps/cli/claude-plugin"]
    D --> E["Rebuild cello (bun run build): its next command<br/>updates the installed plugin folder"]
```

- **Source:** `apps/cli/claude-plugin/` is a local marketplace with one plugin, `cello/`:
  - `commands/orchestrate.md`, which also holds the `LIFECYCLE.md` template
  - `commands/brainstorm.md`
  - `skills/cello/SKILL.md`
  - `agents/builder.md` and `agents/reviewer.md`
  - `.claude-plugin/plugin.json`, whose version must match Cello's (a test checks it)
- **Embedding:** `bun run docs:cli` turns the folder into `apps/cli/src/claudePluginFiles.ts`, the same way it generates `cello guide`. `bun apps/cli/scripts/docs.ts --check` and a unit test both fail when they drift.
- **Install code:** `apps/cli/src/claudePlugin.ts` writes the folder; `apps/cli/src/claudeSettings.ts` adds and removes the settings entries; `installHooks` in `apps/cli/src/cli.ts` runs both.
- **Keep it project-neutral.** The plugin runs in every repo tracked in Cello, so it names commands, not this repo's agents or paths. Anything that differs per project (steps, agents, worktrees, how work lands) belongs in that project's `LIFECYCLE.md`, never in the plugin. Point to `cello guide` instead of copying flags, so it can't drift from the CLI.
- **Keep the skill short.** It's loaded into every session in the project (about 260 tokens for the whole plugin).

The agent-facing details (every edge case of install and uninstall) are in *The cello CLI, for agents*, section "The Claude Code plugin".
