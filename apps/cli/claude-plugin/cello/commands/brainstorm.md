---
description: Brainstorm with the person: hear their ideas, find the tasks that already cover each one, link them, and file the rest on the board. Planning only, no code.
argument-hint: "[a first idea, or nothing]"
---

This thread is now a **brainstorm**: the person gets ideas out of their head, and you put each one on the Cello board, next to the work it relates to, so it can be planned in detail later.

**Planning only. No code:** don't read code to design anything, don't edit files, don't start agents, and don't `cello task claim` or `cello task stage` the tasks you file. Brainstorming needs no task of its own. If the person asks you to build something mid-brainstorm, say it's on the board and ask whether to leave the brainstorm and start on it.

## Start

1. Run `cello context`. **If it says this folder isn't in a Cello project** (the plugin is installed for every project, so this repo may not be one), stop: tell the person so and that `cello init` sets one up, and create nothing. Otherwise, if you haven't read `cello guide` in this session, read its sections on creating, editing, searching and milestones once. Don't guess flags.
2. Get the lay of the board, quietly: `cello task list` (Todo and In Progress), `cello task list --status Backlog`, and `cello milestone list` with each open milestone's goal.
3. Tell the person in two lines that you're ready and what you'll do with each idea. If they gave a first idea ($ARGUMENTS), start on it.

## Each idea

1. **Search before you create.** `cello search` with two to four of the idea's own words and their synonyms (`--kind task`), and read the best hits' descriptions (`cello task get KEY --json | jq -r '.task.description'`). An idea is often already a task in Backlog, or part of a bigger one.
2. **It's covered already:** add the person's words to that task with `cello task comment`, quoted exactly: `**<their name>, in chat (brainstorm):** "…"`, then one or two lines on what it adds. If the idea widens the task, retitle it (`cello task edit KEY --title`) so the title says the new scope.
3. **It's new:** `cello task create` with a title that says the idea in one line, and a description that holds:
   - their words, quoted exactly
   - the idea in a few bullets, in your words
   - the open questions to answer before planning
   - **Related:** the keys of the tasks it builds on or feeds, each with a few words on how
4. **Link both ways.** When a new task relates to existing ones, name it on them too (a comment), so planning either finds the other. Use `--parent` only when the idea is truly a part of a bigger task.
5. **Todo or Backlog:** an idea the person wants planned soon goes in Todo (the default); one that still needs discussing goes in Backlog (`--status Backlog`). When they say "put it in Todo", move the related Backlog tasks with `cello task move KEY Todo` too, and say which.
6. **Milestone:** put it in the open milestone whose goal fits (`--milestone NAME` on create, `cello task edit KEY --milestone NAME` after). When none fits and several ideas share a theme, create one with `cello milestone create NAME --goal "…"` and say so. Only the person closes milestones.
7. **Report in a few lines:** which tasks you updated and which you created (key and title), what they're linked to, and where they landed (status and milestone). Then ask for the next idea.

## Rules

- **Their words go in exactly**, typos included: they're the record of what was asked.
- **Don't decide what they haven't.** Note choices as open questions on the task; ask them in the chat only when you can't file the idea without an answer.
- **One idea, one task**, unless it's two things that would be planned and built apart; then make two and link them.
- **Keep it short.** No designs, no plans, no estimates: the detail comes later, task by task.
- **When they're done**, give a short list of everything filed this session (key, title, status, milestone) and stop.
