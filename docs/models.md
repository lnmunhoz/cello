---
title: When to use which model and effort
summary: Which Claude model and effort level each kind of agent work gets in Cello, why, and when to move up or down. Researchers, planners and builders run Opus at high, reviews mostly Sonnet at medium, search Haiku, and effort is never below medium.
---

## The short version

Two dials decide what an agent costs and how well it works:

- **The model:** which Claude does the work. A bigger model is better at hard, judgment-heavy work, and costs more per token.
- **The effort:** how long it thinks before and between actions. Higher effort means more careful work and more tokens, on the same model.

In Cello every agent has both pinned in its definition (`.claude/agents/*.md`), so nobody has to remember them:

| Agent | Model | Effort | In one line |
| --- | --- | --- | --- |
| `cello-researcher` (the `research` workflow) | Opus 5.5 | high | Weighs the options for a question the human decides before anything is planned, and recommends one |
| `cello-planner` (first, for every build) | Opus 5.5 | high | Decides what to change, where and in what order: the judgment-heavy part |
| `cello-builder` (every build) | Opus 5.5 | high | Follows the plan, test first |
| `cello-data-reviewer` | Sonnet 5.5 | high | Only the risky part (migrations, deletes, settings writes): it reproduces failure cases; Opus takes a second look only at a blocker it can't settle |
| `cello-code-reviewer` | Sonnet 5.5 | medium | Checks a diff against the task and the rules, and for UI work every video and screenshot |
| Search and exploration (`Explore`) | Haiku 5.5 | medium | Finds files and code, fast and cheap |
| Fable 5.2 | only when the human asks | | For the hardest open-ended problems |

**Opus plans, Sonnet builds (Nov 18, CEL-158).** The human moved the hard thinking to a planner on Opus 5.5 at high, and builders to Sonnet 5.5 at high. A builder with a step-by-step plan is doing well-specified terminal work, where Sonnet matches Opus at half the price. The planner never writes code; the orchestrator publishes its plan on the task, and the reviewer checks the branch against it.

**Builders back on Opus (Nov 20, CEL-229).** The human moved the builder back from Sonnet 5.5 to Opus 5.5, at high effort. The planner still plans every build first.

**Research runs Opus too (Nov 20, CEL-212).** Researching a question is the same judgment-heavy work as planning: comparing approaches and libraries, and recommending one. The researcher never writes code; its report is published on the task, and the human picks before anything is planned.

**Effort is never below medium.** The human decided this on Nov 15: low effort saves little on short jobs and risks sloppy work.

**One reviewer checks the code and the evidence (Nov 18).** The code reviewer already did the visual checks, following the visual reviewer's checklist, so that checklist now lives in `cello-code-reviewer.md` and the separate `cello-visual-reviewer` agent is gone (CEL-157). It looks at every video and every light and dark screenshot, not a sample.

**Data reviews moved from Opus to Sonnet (Nov 15).** The human asked for leaner reviews. The data reviewer now checks only the risky part of a branch and reproduces its failure cases, which is terminal work where Sonnet is as strong as Opus at half the price. Opus is asked only for a second opinion on a blocker Sonnet can't settle.

## Which model for which work

```mermaid
flowchart TD
    A["A piece of agent work"] --> P{"Does it research a question<br/>or plan the work?"}
    P -->|yes| O1["Opus 5.5, high<br/>cello-researcher, or cello-planner<br/>first for every build"]
    P -->|no| B{"Does it write the code?"}
    B -->|yes| SB["Opus 5.5, high<br/>cello-builder, following the plan"]
    B -->|no| C{"Could it hurt the human's data?<br/>migrations, backups, restore,<br/>settings files, deleting files,<br/>the desktop panel's security"}
    C -->|yes| O2["Sonnet 5.5, high<br/>cello-data-reviewer: the data paths only<br/>(Opus only for a blocker it can't settle)"]
    C -->|no| D{"Reviewing a diff, or checking<br/>videos and screenshots?"}
    D -->|yes| S["Sonnet 5.5, medium<br/>cello-code-reviewer"]
    D -->|no| E{"Only finding files,<br/>code or facts?"}
    E -->|yes| H["Haiku 5.5, medium<br/>Explore"]
    E -->|no| O3["Opus 5.5, high<br/>when in doubt"]
```

## The four models

| | Haiku 5.5 | Sonnet 5.5 | Opus 5.5 | Fable 5.2 |
| --- | --- | --- | --- | --- |
| What Anthropic says it's for | Lookups, sub-agent search, summaries, classification. Not complex coding. | Well-scoped everyday tasks, fixing bugs, fast iteration | Complex work that needs careful judgment, long migrations and audits; "our strongest daily driver" | The most ambitious, open-ended technical work; can act as an advisor or orchestrator |
| Terminal-Bench 4.0 (agentic coding in a terminal) | 39.2% | 70.6% | 66.4% (at xhigh) | not reported |
| FrontierCode v1.1 (hard coding) | | 46.2% (at max) | 54.4% (54.6% even at medium) | 49.1% vs Opus 45.5% on the newer FrontierCode 2.0 |
| Price per 1M tokens, in / out | $0.10 / $0.50 | $2 / $10 | $4 / $20 | $8 / $40 |
| Default effort | medium | medium in Claude Code | medium | start at high |

What the numbers mean for Cello:

- **Sonnet 5.5 is as good as Opus 5.5 at well-specified terminal work,** for half the price. That makes it the right reviewer: a review is a well-specified job (this diff, this task, these rules).
- **Opus 5.5 leads on hard, judgment-heavy work.** The subtle bugs found this week were all of that kind: a comment delivered three times, a settings file that could be cut short, a restore that failed silently. That judgment now goes into the plan, so the planner runs Opus, and so does the builder that follows it.
- **Haiku 5.5 is 40 times cheaper than Opus per token** and built for sub-agent lookups. It's not for writing code.
- **Fable 5.2 costs twice as much as Opus.** Anthropic itself recommends Opus 5.5 for most work and Fable only when the scope calls for it.

## Effort levels

| Effort | What it does | When to use it in Cello |
| --- | --- | --- |
| low | Fewest tokens, terse, fewer tool calls | Never (the human's rule) |
| medium | The default for Opus, Sonnet and Haiku in Claude Code | Reviews, visual checks, search |
| high | Thinks longer before and between steps | Every plan and build, and data-risk reviews |
| xhigh | Longer still; the best setting for long agentic coding runs on some models | A build that keeps failing review at high, or a large refactor |
| max | The ceiling: maximum thinking, maximum tokens | Only when the human asks, for a problem where correctness matters more than cost |

Two things to know:

- **On the newest models, lower effort often matches older models at high.** Opus 5.5 scored the same on FrontierCode at medium as at max. Higher effort pays off on hard, long tasks, not on routine ones.
- **Effort barely changes how long the answer is.** Length comes from the prompt and the brief, not the effort.

## When to move up or down

Judge by **cost per finished task**, not cost per call. A cheap agent that needs an extra fix round isn't cheap.

Move **up** (Sonnet to Opus, or high to xhigh) when:

- a reviewer finds a blocker the builder should have seen (first check whether the plan missed it)
- a builder on Sonnet keeps leaving the plan or needs a second fix round: give that kind of task an Opus builder
- a task needs a second fix round
- the work touches data, security, concurrency or the sync engine

Move **down** (Opus to Sonnet for a review) when:

- the change is small and well-specified, with tests that prove it
- reviews of that kind of change keep coming back clean

Each review packet says which models built and reviewed the work, so these patterns show up on the board.

## How it's set

- **Agent definitions:** `model:` and `effort:` in the frontmatter of `.claude/agents/cello-planner.md`, `cello-builder.md`, `cello-code-reviewer.md` and `cello-data-reviewer.md`. Claude Code reads these when a session starts.
- **When starting an agent another way** (a general-purpose agent, or `Explore`), the orchestrator passes the same model and effort.
- **LIFECYCLE.md** has the table under "Agents". This page explains it; change both together.

## Sources

- [Claude Sonnet 5.5](https://www.anthropic.com/news/claude-sonnet-5-5) (Anthropic)
- [Claude Opus 5.5](https://www.anthropic.com/news/claude-opus-5-5) (Anthropic)
- [Claude Haiku 5.5](https://www.anthropic.com/news/claude-haiku-5-5) (Anthropic)
- [Claude Fable and Mythos 5.2](https://www.anthropic.com/news/claude-fable-and-mythos-5-2) (Anthropic)

The benchmark numbers are Anthropic's own, from those pages (checked Nov 15, 2026). Third-party trackers disagree even on which Terminal-Bench version they report, so they're left out.
