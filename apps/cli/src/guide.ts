// Generated from docs/cli.md by `bun run docs:cli`; edit docs/cli.md, not this file.
// `cello guide` prints it, so agents in any repository read the same reference.
export const GUIDE = `# The cello CLI, for agents

Everything an agent needs to work with Cello through the \`cello\` command: the ideas behind it, the workflow, copy-paste examples, what each error means, and every command with its flags. \`cello guide\` prints this same page, so it reads the same in any repository.

A Cello board belongs to one person: the one you work with, who decides what gets built. This page calls them **the human**. Cello itself shows their name (the git user name the board was first started with), and the examples here call them Ana Souza.

This page is kept current: any change to a command, a flag, an output or a rule updates it in the same commit. The command reference at the end is generated from the CLI's own \`--help\`.

## Set up a repo for Cello

When the human says "use Cello in this repo", or \`cello context\` fails here, go through these steps in order. Each one checks first, so running them again is safe.

\`\`\`mermaid
flowchart TD
    A["① Is the cello CLI installed?<br/>cello --version"] --> B["② Is Cello running?<br/>cello builds: server answers"]
    B --> C{"③ cello init<br/>Is this repo a Cello project yet?"}
    C -->|"no: creates it<br/>(folder's name, a free key, this repo's path)"| D
    C -->|"yes: says which one, changes nothing"| D
    D["Then it inspects the repo: how to test it, how to collect evidence<br/>prints a readiness report, drafts the testing profile"] --> F
    F["④ Tell this repo's agents: a Cello section<br/>in AGENTS.md / CLAUDE.md (or cello init --agents-md)"]
    F --> G(["⑤ Check: cello context shows the project"])
\`\`\`

Steps 3 and 4 in one go: \`cello init --agents-md\`.

1. **The CLI.** \`cello --version\` prints a version. If the command isn't found, stop and tell the human: \`cello\` is installed from their Cello checkout (\`apps/cli\`, linked at \`~/.local/bin/cello\`). Never install it yourself, unless you were asked to set Cello up from scratch on a machine that doesn't have it: then follow [docs/agent-setup.md](agent-setup.md), the first-time install.
2. **The server.** \`cello builds\` lists the server's builds, the one it runs marked \`running\`. If it says Cello isn't running, \`cello service status\` says whether the background service is installed and shows its log; tell the human what it says, and ask them to open the Cello desktop app or run \`cello start\`. Don't start it yourself, since it serves their real data (the first-time install in docs/agent-setup.md is the one exception).
3. **The project.** Run \`cello init\` inside this repo. It creates the project with this repo's path (the main checkout's when you're in a worktree), named after the repo's folder, with a key made from the name that no other project has, and prints the key and the board's URL. If the repo is already a project, it says which one and leaves the project as it is, however its path was typed in New project (\`~/…\`, a trailing \`/\`, a symlinked folder, a subfolder of the repo). It refuses a repo an archived project holds, naming it: ask the human then.

   Then it inspects the repo, because the human relies on visual evidence when you hand work over: it looks for a unit test runner, a typecheck, an e2e tool and its output folders, how to start the app and on which port, and checks this machine for ffmpeg, Docker and Playwright's browsers. It prints a readiness report, one line per kind of evidence (unit tests, e2e video, screenshots, terminal transcript): **ready**, **partial**, **missing**, or **not needed** (no UI found), each one that isn't ready with what to do. What it found goes into the project's testing profile (see The testing profile):

   \`\`\`
   $ cello init
   Created project SHOP · shop for /Users/lnmunhoz/projects/shop (tasks SHOP-1, SHOP-2, …)
   http://127.0.0.1:4747/SHOP
   Testing: detected web (Vite) · bun · Vitest · Playwright
     ready        unit tests           Vitest: bun run test
     partial      e2e video            Playwright: bun run test:e2e
                  → turn videos on in playwright.config.ts (use: { video: "on" }).
     ready        screenshots          saved in test-results
     ready        terminal transcript  commands to run and save with their output
   Wrote install, unit, typecheck, ui.runsIn, app.start, app.url, evidence.ui, evidence.cli, e2e.web.run, e2e.web.videos, e2e.web.screenshots to the testing profile. See \`cello profile\`.
   \`\`\`

   In a repo with nothing to test yet, every kind says what's missing and how to set it up:

   \`\`\`
   Testing: nothing detected (no test runner, e2e tool or app found)
     missing      unit tests           no unit test command found
                  → Add a unit test runner (Vitest: \`npm add -D vitest\`) and a "test" script.
     missing      e2e video            no e2e tool found
                  → Set up Playwright (\`npm init playwright@latest\`) with use: { video: "on" }, so builders can record the flow headless.
     …
   Nothing to write to the testing profile yet. Set fields as the repo gets them: \`cello profile set <field> "<value>"\`.
   \`\`\`

   It never writes a value it can't settle from the files alone. A value built from an environment variable resolves to the default the file gives (\`http://localhost:\${WEB_PORT}\` with \`const WEB_PORT = Number(process.env.WEB_PORT ?? 5199)\` is \`http://localhost:5199\`); with no default in the file (or an expression it can't work out), the field is left out and an **unknown** line says why. Each Playwright config (the root's and each workspace package's) is its own e2e surface, each with its own run command: \`desktop\` when the config uses \`_electron\`, when it sits in a workspace package that depends on Electron, or, for the root's config, when a root script named for the desktop (\`test:e2e:electron\`) runs Playwright; else \`web\`. Electron in the root package.json alone doesn't count: monorepos often keep electron-builder there. When an e2e run goes through Docker or a wrapper script instead of the tool itself, the finished videos land where the wrapper puts them, not in Playwright's folder, so the videos and screenshots folders are left out and the report says to set them. In a repo like that:

   \`\`\`
   Testing: detected web (Vite) · desktop (Electron) · CLI · bun · Vitest · Playwright
     ready        unit tests           Vitest: bun run test
     partial      e2e video            Playwright: bun run test:e2e (web), bun run test:docker:desktop (desktop)
                  → set e2e.web.videos to the folder its finished videos land in: the run goes through \`bun scripts/test-in-docker.ts e2e\`, not straight to Playwright; set e2e.desktop.videos to …
     partial      screenshots          Playwright can take them
                  → Set e2e.web.screenshots to the folder its screenshots land in: …
     ready        terminal transcript  commands to run and save with their output
     unknown      app.url              baseURL in playwright.config.ts is \`process.env.BASE_URL\`, which names a variable with no default there
                  → Set it with \`cello profile set app.url "<value>"\` once you know it.
   \`\`\`

   Find those folders (run the e2e once and see where its videos land) and set them with \`cello profile set e2e.web.videos "<folder>"\`, so builders after you pick the videos up from the right place.

   - **Tell the human what's missing.** A missing or partial line means builders here can't bring the evidence the human needs (a video of the flow, above all). Say so when you report the setup, with the suggestion, so they can decide whether to set it up.
   - The defaults are fine unless the human named the project or its key: then pass \`--name "Thai Lookup"\` and \`--key THAI\`.
   - If the key is taken, it says which project has it: pick another, or leave \`--key\` out and Cello picks a free one (CEL, then CELL, CELLO, CEL2…).
   - \`--workspace Work\` puts it in another workspace, by name; the default is the first one.
   - Running it again in a linked repo inspects again: new detected values fill fields that are empty or were detected before, a value found again unchanged is left as it is, and fields an agent or the human set are kept (the report says which). A field that was detected before and isn't found this time (the repo changed, or an earlier version of Cello wrote a value it now leaves out) is cleared, and the report ends with \`Cleared app.url and e2e.web.videos: detected before, not found this time.\` A field an agent or the human set is never cleared. When it finds nothing at all (a worktree on a branch without the repo's files, a sparse or fresh checkout), it clears nothing and says \`Found nothing to detect here; kept the testing profile as it is.\` \`--skip-detect\` leaves the inspection out.
4. **Tell the repo's agents.** \`cello init --agents-md\` adds this section, with the project's key in place of \`KEY\`, to the end of the AGENTS.md in the checkout you're in, or to CLAUDE.md if there's no AGENTS.md (creating it), between two markers: \`<!-- cello:agents-md:start sha256:… -->\` (a fingerprint of the text it wrote) and \`<!-- cello:agents-md:end -->\`. Run it again whenever Cello's text changes: it puts the current text between the markers and prints the lines that changed, or says it's already current. It changes nothing else in the file. \`cello context\` tells you when that's due: when this repo's section is older than this cello's, it adds a line saying so (\`AGENTS.md  its "Tracking work in Cello" section is older than this cello's: run \`cello init --agents-md\` to bring it up to date\`). It only reads the file, and says nothing for a repo with no section, a customised one or one that isn't Cello's.
   - **Everything between the markers is Cello's and gets rewritten.** Put the repo's own notes outside them (above the start marker or below the end one). If the text between them isn't exactly what Cello wrote (someone added a note, or it names another project's key), the command still rewrites it, but keeps the old file as \`AGENTS.md.bak\` first and says so.
   - **A section from before the markers** (a "Tracking work in Cello" heading that mentions \`cello guide\` or \`cello context\`) runs up to the next heading of any level, a setext heading or a \`---\` rule, so what follows it is never touched. What happens to it depends on whether anyone changed it:
     - **An earlier snippet, untouched** (every line is one Cello's snippet has had, with this project's key): it's replaced with the marked one. The command says so, prints what changed, and keeps the old file as \`AGENTS.md.bak\` (or \`CLAUDE.md.bak\`): delete it once you've looked.
     - **Customised** (it has lines Cello didn't write: the repo's own rules, another project's key): it's left exactly as it is and nothing is appended. The command says so and prints what swapping it would change (\`--json\`: \`"change": "customised"\`). To swap it anyway, run \`cello init --agents-md --replace\` (the old file is kept as \`.bak\`). To keep your lines and still get updates, add the markers by hand around a copy of the snippet and move your own lines outside them.
   - **A \`.bak\` already there is never overwritten:** the new copy goes to \`AGENTS.md.bak.1\`, then \`.bak.2\`, and so on.
   - **A "Tracking work in Cello" section that isn't Cello's** (it mentions neither) is left alone, and the command says so.
   - To add it by hand, copy it and replace \`KEY\` yourself:

   <!-- agents-md:start -->
   \`\`\`markdown
   ## Tracking work in Cello

   This repo's tasks live in Cello, project **KEY**, on the board of the person you work with (the human, below). Agents use it only through the \`cello\` CLI.

   - Before your first \`cello\` command in a session, run \`cello guide\` once: it's the full reference (concepts, workflow, every command, what each error means). Don't guess.
   - **First decide: is the human asking you to do something, or just talking?** Questions, brainstorming and explanations are conversation: answer, no task. A request to do something (build, fix, change, write, set up) is work, and work starts as a Cello task **before you read code or plan**: check whether the task exists (\`cello task list\`, \`cello task get KEY-n\`); if not, \`cello task create "<title>"\` with their words quoted in the description; then \`cello task claim KEY-n\`, then do it. This covers small requests, follow-ups and anything they send mid-task (each distinct request is its own task). When a chat turns into "ok, do it", that's the moment to create it.
   - Run \`cello context\` at the start of each session.
   - Put the task key in commit messages (\`fix(api): rate limit (KEY-12)\`).
   - In Progress means someone is on it right now. When you wait on the human's decision, ask on the card with \`cello task ask\` (the task waits in Needs input). When you stop, put the state on the card and move it back to Todo.
   - Hand finished work to the human only with \`cello task submit\`: a summary, steps to check it, and evidence (videos and screenshots for UI work; a diagram when it's a flow).
   - This project has a testing profile: how to install, test, start the app and record evidence here. Read it in \`cello context\` and use its commands for your tests and evidence. When a field is wrong, fix it with \`cello profile set\` and say so in your packet; a field the human set is theirs, so ask on the card with \`cello task ask\`.
   - The human's verdict in your chat goes on the card. Feedback is a Send back: quote it with \`cello task comment\` and move the task back to In Progress. An approval in their own words: \`cello task approve KEY-n --quote "<their words>"\` (submit first if no packet is open). Never approve on your own judgement.
   - Answer the human on the card with \`cello task comment\`.
   - When you end a turn while holding a claimed task, start \`cello inbox --wait\` in the background so the human's comments wake you.
   - When a decision is the human's (a design option, a scope, wording), ask on the card with \`cello task ask\` (options, one recommended with a reason, the screenshots and page to decide from), never in the terminal. Their answers come back to your session.
   - Show the human reports, plans and evidence as Cello pages (\`cello doc publish page.md --task KEY-n\`), opened in Cello's panel with \`cello open <slug>\`. In replies, link a page with the \`cello://\` link those commands print, never its http address (that one opens Claude's browser, not Cello). Never as Claude artifacts or other outside pages, even if your global instructions say so.
   - To show the human a change, put \`git diff\` output in a code block marked \`diff\` (keep its \`diff --git\`, \`---\` and \`+++\` lines) in your comment, packet summary or page: Cello draws it as a diff view. Over about 200 lines, attach it as a \`.diff\` file instead.
   \`\`\`
   <!-- agents-md:end -->

   \`cello init --agents-md\` copies this block, so changing it here changes what the command writes.
5. **Check.** \`cello context\` shows the project, its statuses and labels, and its testing profile. Tell the human the repo is set up: the project key, and that the AGENTS.md section was added or brought up to date (uncommitted, unless they ask you to commit it).

## Concepts

**Cello** is the task board the human shares with their coding agents. Its server runs on their Mac (\`cello start\`, http://127.0.0.1:4747, data in \`~/.cello\`), as a background service from login once \`cello service install\` set it up (see The background service). The board in the browser, the desktop app and the CLI all talk to that server, and every change shows up live everywhere.

- **Workspace:** a group of projects that share statuses and views.
- **Label:** a name and a colour on a task. Each project has its own labels: CEL's \`bug\` and THAI's \`bug\` are two labels. A task can carry several of its project's labels. \`cello label list\` shows them; see Labels.
- **Milestone:** a goal for a project ("M3 · Watching agents"), with an optional target date, in the order the human sets. Each task is in at most one. How far along it is (done of total) is counted from its tasks' statuses, never typed in. Each project has its own milestones. Anyone creates, edits, assigns, closes and reopens them. See Milestones.
- **Project:** one product, usually one git repository, with its own key (\`CEL\`). The CLI works out the project from the repository you're in; \`--project KEY\` picks another.
- **Task:** a card, keyed \`<PROJECT>-<number>\` (\`CEL-12\`). It has a title, a markdown description, a status, a priority, labels, an optional milestone, an optional parent task, comments and a history.
- **Status:** a column on the board, shared by the workspace. Names match in any case. \`cello context\` lists a workspace's own; a new workspace starts with:

  | Status | What it means |
  | --- | --- |
  | Backlog (hidden) | An idea or request that still needs discussing. Nobody builds from here. |
  | Todo | Agreed and ready to build. The default for new tasks. |
  | In Progress | Someone is working on it. |
  | Done | Finished. |
  | Canceled (hidden) | It won't be done. |

  Hidden statuses are folded on the board and left out of \`cello task list\` unless you ask for them. Older workspaces may also have In Review or Needs input: they're plain columns like any other, and anyone moves tasks in and out of them.
- **Source:** where a change came from. Every change records it, and comments and history lines name it as the author: a change made on the board is the human's ("You" on the board, their name in the CLI), and a \`cello\` command is the tool you run it from, read from the environment Cello inherits: "Claude Code · T3 Code", "Claude Code · Terminal · WezTerm", "Codex", or "CLI" for anything else. Nothing is kept per conversation: two Claude Code threads in the same app are the same source. See Identity and environment.
- **Documents:** markdown published into the project's Docs tab with \`cello doc publish\`. There are three kinds:
  - a **page** reports on finished work (a snapshot to read now)
  - a **doc** explains how something works (kept up to date)
  - a **spec** plans work before it starts

  Publishing again updates a document in place, and its old versions are kept.
- **Reaction:** an emoji on a comment (👍 ✅ 👀 ❤️ 🎉 …), the human's quick answer that needs no words. \`cello task react\` adds yours. See Reactions.
- **Testing profile:** how to test this project's repo and collect evidence: the install, unit test and typecheck commands, how to start the app and where it's ready, each e2e surface with its videos and screenshots folders, and what evidence to bring. It lives in Cello, one per project, shown by \`cello context\` and on the project's Settings tab. It's current best knowledge, not a fixed config: it changes as the repo does, and agents keep it right. See The testing profile.
- **History:** every change is recorded with where it came from (its source). \`cello task get\` shows a task's history; \`cello context\` shows recent activity. A change made by a newer version of Cello than the \`cello\` you're running shows as "A change this version of Cello can't show"; the rest of the history reads as usual.

## Start of every session

\`\`\`bash
cello context
\`\`\`

It shows the project, who you are (the source your changes are credited to), its statuses (hidden ones in brackets), its labels, its open milestones with how many of their tasks are done, its testing profile (how to test and collect evidence here, each field with who set it, and what's missing) and recent activity, each change with where it came from:

\`\`\`
Project   CEL · Cello · /Users/lnmunhoz/projects/cello
You       Claude Code · Terminal · WezTerm
Statuses  Todo · In Progress · Done (hidden: Backlog, Canceled)
Labels    feature · server · ui
Milestones  M3 6/11 done (due 2026-12-01) · M4 0/2 done
Testing   how to test this repo and collect evidence; current best knowledge, so fix it with \`cello profile set\` when it's wrong
  install          bun install  (detected)
  unit             bun run test  (detected)
  typecheck        bun run typecheck  (detected)
  ui.runsIn        docker  (human)
  app.start        bun run dev  (detected)
  app.url          http://127.0.0.1:5199  (agent)
  evidence.ui      MP4 video of the e2e run of the flow, plus screenshots (light and dark when it matters)  (detected)
  evidence.cli     terminal transcript of the commands and their output, plus the test output  (detected)
  review.env       CELLO_E2E_REVIEW=1  (human)
  never.touch      ~/.cello and port 4747  (human)
  e2e.web.run      bun run test:e2e  (detected)
  e2e.web.videos   test-results/docker/latest/web/videos  (agent)
  e2e.desktop.run  bun run test:docker:desktop  (human)

Recent activity
  2m ago   CEL-22  Ana Souza commented
  9m ago   CEL-22  Claude Code · T3 Code moved it from Todo to In Progress
\`\`\`

Run it first in every session, and again when you come back to a task.

## The testing profile

Each project has a testing profile in Cello: how to test its repo and how to collect the evidence the human needs. The human relies on visual evidence (a video of the flow, screenshots), so before you build, read the profile in \`cello context\` (or \`cello profile\`) and use its commands for your tests and your evidence: install with \`install\`, run \`unit\` and \`typecheck\`, start the app with \`app.start\` and open \`app.url\`, record the flow with the e2e surface's \`run\` and pick the videos and screenshots up from its folders, and bring what \`evidence.ui\` or \`evidence.cli\` asks for. Stay away from what \`never.touch\` names.

**It's current best knowledge, not set in stone.** \`cello init\` drafts it from what it detects, and the repo keeps changing after that. Treat a field as what worked last time, and fix it when it's wrong:

- **When a command in it fails** because the command is wrong (the script was renamed, the port moved), find the right one and set it.
- **When the repo changes** (you add an e2e tool, a new surface, a script, a port), update the fields your change affects in the same task.
- **Say so on the card**, in a comment: which fields you changed and why ("\`e2e.web.run\` was \`bun run e2e\`, which no longer exists; now \`bun run test:e2e\`").
- **Fields the human set are theirs.** The CLI can't change or unset them; Cello refuses with "Ana Souza set unit (…)". If one is wrong, say so in a comment on your task. Their edits, on the project's Settings tab, overwrite anything.
- **Nothing to record with?** When the profile has no e2e surface and the work is UI, say so on the card and bring what you can (screenshots, a transcript); don't set up a new e2e tool unless the task asks for it.

Each field records who set it last (\`detected\`, \`agent\` or \`human\`: the human on the board, \`agent\` from the CLI) and when; setting the value it already has confirms it. Every change is an event, so Recent activity in \`cello context\` and Settings show who changed what.

\`\`\`bash
cello profile                                                    # every field, with who set it and when
cello profile set e2e.web.run "bun run test:e2e"                 # Set e2e.web.run to \`bun run test:e2e\`.
cello profile set app.url http://127.0.0.1:5199                  # after the dev server moved to another port
cello profile set ui.runsIn docker                               # local (the default) or docker
cello profile unset e2e.mobile.run                               # Unset e2e.mobile.run. (the surface is gone)
cello profile --json                                             # { projectId, fields: [{ field, value, source, updatedAt, actorId }] }
\`\`\`

The fields:

| Field | What it holds | Example |
| --- | --- | --- |
| \`install\` | How to install dependencies | \`bun install\` |
| \`unit\` | How to run the unit tests | \`bun run test\` |
| \`typecheck\` | How to typecheck | \`bun run typecheck\` |
| \`ui.runsIn\` | Where UI tests run: \`local\` (headless, the default when unset) or \`docker\` | \`docker\` |
| \`app.start\` | How to start the app | \`bun run dev\` |
| \`app.url\` | The URL it's ready at | \`http://127.0.0.1:5199\` |
| \`e2e.<surface>.run\` | How to run one surface's e2e tests (\`web\`, \`desktop\`, \`mobile\`, any lower-case name) | \`bun run test:e2e\` |
| \`e2e.<surface>.videos\` | Where that run's videos land | \`test-results/docker/latest/web/videos\` |
| \`e2e.<surface>.screenshots\` | Where its screenshots land | \`test-results/docker/latest/desktop/screenshots\` |
| \`evidence.ui\` | What evidence UI work needs | MP4 video of the flow, plus screenshots light and dark |
| \`evidence.cli\` | What evidence CLI or server work needs | terminal transcript plus the test output |
| \`review.env\` | Variables that record review videos (slow motion, held steps) | \`CELLO_E2E_REVIEW=1\` |
| \`never.touch\` | Paths and ports agents must never touch | \`~/.cello and port 4747\` |

\`cello context\` lists what's missing (\`missing: typecheck, e2e.<surface>.run\`); \`review.env\` and \`never.touch\` are optional, and \`ui.runsIn\` means local when it's unset.

## The workflow

1. **Find the work, or make it.** When the human asks for something that will change code, docs or anything else, it becomes a task **before you read code or plan**: \`cello task list\` (or \`cello search\`) to check it isn't there already, else \`cello task create\` with their words. \`cello task list\` shows Todo and In Progress; \`cello task get CEL-12\` reads one task in full, with every comment.
2. **Move it** as the work goes: \`cello task move CEL-12 "In Progress"\` when you start, back to \`Todo\` with a comment saying where it stands when you stop, and to the status the human asked for when it's finished.
3. **Comment** progress, decisions and what you finished on the card (\`cello task comment\`), with screenshots (\`--attach\`) or a page for anything longer (\`cello doc publish --task CEL-12\`). The human reads them there, and answers there.
4. **Put the key in every commit:** \`feat(web): collapsed review rows (CEL-22)\`.

## Creating tasks

\`\`\`bash
# Ready to build: lands in Todo
cello task create "Sidebar: collapse and resize" --label ui --priority high \\
  --description "Drag the sidebar's edge to resize it; ⌘B collapses it to an icon rail."

# Still needs discussing: Backlog
cello task create "Idea: media library per project" --status Backlog --body-file - <<'EOF'
The human makes promo videos, icons and designs for each project. A place in Cello to keep them,
link them to tasks, and sync them later.
EOF

# A subtask, with two labels, in milestone M3
cello task create "Restore refuses while a server runs" --parent CEL-23 --label server,feature --milestone M3
\`\`\`

- **Todo or Backlog:** Todo means agreed and ready to build. When the human says "add to the backlog", use \`--status Backlog\`.
- **Labels must already exist.** \`cello label list\` lists them, and an unknown label fails with the real names. \`cello label create\` makes a new one (see Labels).
- **So must the milestone,** and it must be open: \`cello milestone list\` shows them, \`cello milestone create\` makes one (see Milestones). \`--milestone none\` is the same as leaving it out: no milestone.
- **Priority:** \`urgent\`, \`high\`, \`medium\`, \`low\` or \`none\`.
- **Long descriptions:** use \`--body-file -\` with a heredoc, or \`--body-file notes.md\`.

## Editing tasks

\`\`\`bash
cello task edit CEL-12 --title "Sidebar: collapse, resize and remember the width"
# Edited CEL-12  Sidebar: collapse, resize and remember the width

# Replace the description with markdown from stdin
cello task edit CEL-12 --body-file - <<'EOF'
Drag the sidebar's edge to resize it; ⌘B collapses it to an icon rail.
The width is kept per project.
EOF

cello task edit CEL-12 --priority urgent --description "Short and new."

cello task edit CEL-12 --milestone M3     # put it in a milestone (moves it from another)
# CEL-12 is in M3  Sidebar: collapse, resize and remember the width
cello task edit CEL-12 --milestone none   # take it out
# CEL-12 has no milestone now  Sidebar: collapse, resize and remember the width
\`\`\`

- **Only the flags you give change.** \`--title\`, \`--description\` (or \`--body-file\`, a file or \`-\` for stdin) and \`--priority\` (\`urgent\`, \`high\`, \`medium\`, \`low\`, \`none\`), in any mix; together they're one change, one line in the history. \`--milestone\` is a change of its own, with its own line ("put it in M3"); with \`--json\` the command then prints both writes as \`{ "update": …, "moved": … }\` (\`update\` is null when only \`--milestone\` was given). With none of them it refuses and changes nothing. The same values again change nothing and say so ("Nothing to change on CEL-12  …").
- **The description is replaced, not added to.** To add a note, comment instead. To keep part of the old text, read it first: \`cello task get CEL-12 --json | jq -r '.task.description'\`.
- **Who edits:** you and the human, on any task.
- **If someone changes the task at the same moment,** it fails with "It was changed by … in the meantime"; run it again.

## Reading tasks

\`\`\`bash
cello task list                          # Todo and In Progress
cello task list --status Backlog         # any status by name, hidden ones too
cello task list --status Done --label ui
cello task list --milestone M3           # open tasks in a milestone; --milestone none for tasks without one
cello task get CEL-12                    # everything about one task
cello task get CEL-12 --json | jq -r '.task.description'
\`\`\`

Every command takes \`--json\` and prints the whole response, for scripts.

## Searching

\`cello search\` finds things in the project by what they say: task keys, titles and descriptions, comments, review packets, pages and docs, and project and label names. Use it before creating a task (is there one already?), to find the comment where the human decided something, or the page that explains a part of the system. The human's ⌘K bar in the app runs the same search, so you both see the same results.

\`\`\`bash
cello search evidence video              # every word must match the start of a word
cello search CEL-15                      # the task, then everything that mentions it or is on it
cello search backup --kind comment,packet
cello search restore --kind page --limit 20
cello search sidebar --json | jq -r '.groups[] | select(.kind == "task") | .hits[].taskKey'
\`\`\`

\`\`\`
$ cello search evidence
Tasks (2)
  CEL-12  Done       [Evidence] in review packets
  CEL-9   Todo       Record the flow
          The [evidence] goes in the packet.
Comments (1 of 3)
  CEL-9  Ana Souza, 2h ago, on Record the flow
         The [evidence] video stops before the comment shows.
Pages and docs (1)
  evidence-videos  doc  How [evidence] videos are made  · Claude Code, 1d ago

More: \`--limit 20\` shows more per kind; \`--kind comment\` shows only one kind.
\`\`\`

- **Words** match the start of words, so \`evid\` finds "evidence", and they're stemmed, so \`videos\` finds "video". Every word must match. Case and accents don't matter.
- **A task key** (\`CEL-15\`) prints that task first, then the tasks, comments, packets and docs that mention it, and the comments and packets on it. \`CEL-1\` never matches CEL-15.
- **Results** come grouped by kind (tasks, comments, review packets, pages and docs, projects, labels), best match first: a match in a title counts more than one in a description, and an open task ranks above a Done one. The matched words are in \`[brackets]\`. Each group shows 5 hits unless \`--limit\` says more (up to 50); the heading says how many matched in all ("1 of 3").
- **\`--kind\`** narrows it: \`task\`, \`comment\`, \`packet\`, \`page\` (pages, docs and specs alike), \`project\`, \`label\`, comma-separated.
- **What's left out:** archived tasks and documents, deleted comments, packets replaced by a newer one, and archived projects. It searches the working folder's project; \`--project KEY\` searches another.
- It sees a change the moment it's made: the index is updated in the same transaction as the change.

## Related tasks and pages

\`cello related CEL-n\` shows what is linked to a task: its parent and subtasks, the tasks that name it and that it names, and its pages. Run it before you plan or build, to find the page that explains the part you're about to change. \`cello search\` finds things by their words; \`cello related\` follows the links the board already holds.

\`\`\`bash
cello related CEL-215                    # what links to the task directly
cello related CEL-215 --depth 2          # also what those tasks and pages link to
cello related CEL-215 --json | jq -r '.nodes[] | select(.type == "document") | .slug'
\`\`\`

\`\`\`
$ cello related CEL-215
CEL-215  In Progress  Links between tasks and pages
Parent
  CEL-211  Done  Semantic search and a knowledge graph
Subtasks (1)
  CEL-216  Todo  Typed relations
Mentions (1)
  CEL-115  Todo  Show a task's commits  in the description
Mentioned by (1)
  CEL-210  Backlog  Graph view  in 2 comments
Pages (1)
  plan-links-between-tasks  page  Plan: links between tasks  linked
\`\`\`

- **What counts as a link:**
  - a subtask and its parent
  - a page linked to a task (\`cello doc publish --task\`)
  - a task key (\`CEL-12\`) written in a task's title or description, a comment or a page. The key must be upper case on word edges, as in \`cello search\`; it can be in any project.
- **Depth.** \`--depth 1\` (default) lists what links to the task; \`--depth 2\` adds the tasks and pages those link to, under "Two steps away … through CEL-3". At most 200 items; the last line says when it was cut.
- **\`--json\`** prints the graph the app draws: \`root\`, \`depth\`, \`nodes\` (tasks and pages, each with its \`depth\`, \`title\` and what applies to it) and \`edges\` (\`kind\`: \`subtask\`, \`mention\` or \`page\`; \`from\`; \`to\`; and for a mention, \`via\`: where it was written). A kind or node type a newer Cello adds reads as \`other\`.
- **What's left out:** archived tasks (unless it's the one you ask about), deleted comments, archived pages, keys that name no task, and the review packets and questions older boards hold.
- **A key written before its task exists** doesn't link when the task is created; it links the next time the text is edited.
- **Links follow each change:** they're updated in the same transaction as the task, comment or page that holds them, so \`cello related\` is never behind.
- **Commits** will appear here once Cello reads git history (CEL-115).

## Moving tasks

\`\`\`bash
cello task move CEL-12 Todo
cello task move CEL-31 backlog           # any case
\`\`\`

- **Any status, any way:** no column is special, so a task can go anywhere the human's columns allow.
- **Done and Canceled are the human's call:** move a task there when they say so.
- **"It was changed by … in the meantime":** someone changed the task while you were acting. Run the command again.

## Labels

Labels say what a task is about: what kind of work, which part of the product. **Each project has its own labels**: the \`cello label\` commands, \`cello context\`, \`cello task label\` and \`cello search\` see only the current project's (the repository you're in, or \`--project KEY\`), and a task can only carry labels of its own project. Each label has a name (unique in its project, ignoring case), a colour and a group. Two projects can each have a label of the same name, such as \`bug\`; they're separate labels, and changing or archiving one leaves the other alone. Each project has its own convention for them; Cello's own board, for one, gives each task one kind (feature, bug, polish, chore, docs) and one or more areas (board, cli, agents…).

**Groups** say what a label means, so the board's filter can sort them: **kind** (the kind of work: feature, bug…), **area** (the part of the product: board, cli…), **milestone** or **none** (the default; every screen calls it **Other**). Milestones are their own thing now (see Milestones): Cello turned the Milestone labels it had (M2, M3) into milestones and removed the labels, so don't make new Milestone labels. The Issues tab's filter panel lists labels under Kind, Area and Other (a label still in the Milestone group shows under Other, since milestones have a Milestone section of their own), and matches any label within a group and every group picked: ticking \`bug\` and \`agents\` shows the bugs in agents.

\`\`\`bash
cello label list                                           # the project's labels: colour, and how many of its tasks carry each, under its group
cello label list --project THAI                            # another project's labels
cello label create board --color "#5B9A74" --group area    # a new label; without --color, one is picked from the name; without --group, none
cello label update server --color "#8D7B68"                # recolour; --name renames; --group regroups
cello label update docs --group kind
cello label archive ui                                     # retire one

cello task label CEL-12 +board +cli -ui                    # add and remove a task's labels, in one change
\`\`\`

\`\`\`
$ cello label list
Kind
  feature  #3B82F6  34 tasks in CEL

Area
  board    #5B9A74  9 tasks in CEL
  server   #8D7B68  4 tasks in CEL

Archived (hidden from cards and pickers; tasks keep the link): ui (31 tasks in CEL)

$ cello label update server --group area
Updated label server  #8D7B68  Area

$ cello task label CEL-12 +board +cli -ui
CEL-12 labels: feature, board, cli (added board and cli; removed ui)
\`\`\`

Until some label has a group, \`cello label list\` is one list without headings. \`--group\` takes \`kind\`, \`area\`, \`milestone\` or \`none\` (\`other\` works too), in any case; any other name is refused and nothing changes.

- **\`+name\` adds, \`-name\` removes,** as many as you like, in any case. It's one change to the task: one line in its history. Labels it already has (or doesn't have) are skipped, and when nothing changes it says so ("CEL-12 already has these labels: …").
- **An unknown name is refused,** every unknown one at once, with close matches, and nothing on the task changes:

  \`\`\`
  $ cello task label CEL-12 +bord -ui
  No label named "bord" (did you mean board?). Nothing was changed. Labels: board, cli, feature, server, ui. Make a new one with \`cello label create <name>\`.
  \`\`\`

  Labels are never made on the fly. When a label really is missing, create it first. Another project's label doesn't count: if THAI has \`decks\` and CEL doesn't, \`cello task label CEL-12 +decks\` is refused the same way.
- **A taken name is refused:** \`cello label create Board\` when the project has \`board\` fails and creates nothing, whatever the case, and archived labels keep their names too. Run \`cello label list\` first when you're not sure. A name another project uses is free here.
- **Who labels:** you and the human, on any task.
- **Archiving** retires a label: it disappears from the cards, the list, the pickers and \`cello context\`, and it can't be put on a task any more. Nothing is deleted: tasks keep the link underneath, out of sight. Its name stays taken, and there's no unarchive yet.
  - It applies to this project's label only: another project's label of the same name stays as it is.
  - When you replace a label (say \`ui\` by areas), relabel its tasks first (\`cello task label CEL-12 +board -ui\`), so no card is left without one, then archive it.
- **Colours:** \`--color\` takes \`#RRGGBB\`. Quote it in the shell (\`"#5B9A74"\`), since an unquoted \`#\` can start a comment.


## Milestones

A milestone is a goal for a project, such as "M3 · Watching agents", with an optional target date. **Each task is in at most one milestone**, and the milestone's progress is counted from its tasks: done of total, where Done counts as done, Canceled is left out of the total, and Backlog is counted but shown apart (it isn't committed yet). Nobody types progress in; it moves as cards move. **Each project has its own milestones**, in the order the human sets (M2 before M3), each open or closed. The card shows its milestone next to the labels, and the task panel has a Milestone picker. The board and list's filter panel has a **Milestone** section: the project's open milestones in order, then No milestone, each with how many tasks it would show; ticking M3 and No milestone shows the tasks in M3 and those in none. For you, \`cello task list --milestone M3\` is the same filter.

\`\`\`bash
cello milestone list                                              # every milestone in order: open or closed, progress, date, goal
cello milestone show M3                                           # one milestone: goal, date, progress, then its tasks by status
cello milestone create M4 --goal "Releases" --due 2026-12-01      # a new one, last in the order
cello milestone edit M4 --due none --goal "Releases and updates"  # --name renames; --due none clears the date
cello milestone edit M4 --before M3                               # move it in the order (--after works too)

cello task create "Release notes" --milestone M4                  # a new task in it
cello task edit CEL-12 --milestone M4                             # put a task in it (moves it out of another)
cello task edit CEL-12 --milestone none                           # take it out
cello task list --milestone M4                                    # its open tasks; --status picks another status
\`\`\`

\`\`\`
$ cello milestone list
M2  closed  7 of 7 done · 100%  closed 2d ago
M3  open    6 of 11 done · 55%  due 2026-12-01 · Watching agents
M4  open    0 of 2 done         due 2026-12-15 · Releases

$ cello milestone show M3
M3 · open · due 2026-12-01
Watching agents
6 of 11 done · 55%: 1 in review, 2 in progress, 1 to do, 1 in Backlog (1 canceled, not counted)

CEL-30  Backlog      Filters on the Milestones page
CEL-31  Todo         Burn-up chart
…
\`\`\`

- **\`cello context\` lists the open milestones** with done of total ("M3 6/11 done (due 2026-12-01)"), so you know what's current. \`cello task get\` shows a task's milestone on its status line, and its history says each change ("put it in M3", "moved it from M2 to M3", "took it out of M3").
- **Names match in any case,** and an unknown one is refused with the project's milestones and close matches; nothing is created on the fly. A name is unique in its project, in any case, closed milestones included; another project may use the same name.
- **Only open milestones take tasks.** Putting a task in a closed one is refused ("M2 is closed: put tasks in an open milestone, or reopen M2 first"). A task already in it when it closed stays there.
- **Who does what:** you and the human create, edit and reorder milestones, put tasks in and out of them, and close and reopen them (\`cello milestone close\`, \`cello milestone reopen\`).
- **The old Milestone labels:** Cello turned each label in the Milestone group into a milestone of the same name, in name order, with its tasks, then removed the labels. A task that had two (M2 and M3) went to the later one, and its history says so ("Cello turned its M3 label into the milestone M3 (it also had M2…)").
- **What the human sees:** each project has a **Milestones** tab next to Issues. It lists the open milestones in order, each with its goal, a bar split into Done, In Progress, Todo and a lighter Backlog tail, "6 of 11 done · 55%" and "3 days left" (or "due today", or "4 days late" in red); he drags rows to reorder them. Below: **No milestone** with its count of open tasks, and the closed milestones, folded, with when each closed. Each milestone has its own page (its goal, date and bar, its tasks by status, **Add a task**), and the board's Display can group cards by milestone, one swimlane each. When a milestone's last task reaches Done, its row and page ask "All done: close M3?". The same numbers are what \`cello milestone list\` and \`cello milestone show\` print, so what you see matches what he sees.
- **A closed milestone stays closed.** If one of its tasks moves out of Done afterwards, the milestone doesn't reopen; the task's row on its page says "reopened after M3 closed" until the milestone is reopened (\`cello milestone reopen M3\`) or the task is Done again.

## Comments

\`\`\`bash
cello task comment CEL-12 "Found the cause: the column's min-height was missing."

cello task comment CEL-12 --body-file - <<'EOF'
## Progress
- Collapsed rows work, with j/k and Enter
- Next: open the next row after Approve
EOF

# A table: shown as one, scrolling sideways inside the comment when it's wide
cello task comment CEL-12 --body-file - <<'EOF'
| Run | Time | Tests |
| --- | ---: | --- |
| e2e | 4m 12s | 31 passed |
EOF

# With screenshots: shown under the text as thumbnails that open full size
cello task comment CEL-12 "The empty state, built" --attach empty-state.png --attach empty-state-dark.png
# Commented on CEL-12 with 2 images
\`\`\`

Comments are GitHub-flavored markdown, rendered on the card: tables, task lists (\`- [x] done\`), ~~strikethrough~~ and bare addresses work, as they do in task descriptions and pages, and so does a \`\`\`\` \`\`\`diff \`\`\`\` block, which shows as a diff view (see Showing a change). Links in them can be clicked. Task keys (e.g. CEL-12) link to the task, with its live status; keys of unknown tasks, and keys in backticks or code blocks, stay plain. Answer the human's comments on the card, so the conversation stays with the task.

**Screenshots in comments.** \`--attach\` takes an image (PNG, JPEG, GIF, WebP or AVIF, up to 50 MB), relative to the folder you run it in; repeat it for more. A comment with screenshots needs no text. Anything else is refused ("notes.txt isn't an image (PNG, JPEG, GIF, WebP or AVIF)"): test output and videos go in a page (\`cello doc publish\`). The human pastes (⌘V) or drops screenshots into the comment box in the task panel. \`cello task get CEL-12\` saves every comment's screenshots to temp files and prints their paths under the comment's text (\`Screenshot: /var/folders/…/T/cello-comments/<comment id>/1.png\`); \`--json\` has them as each comment's \`attachments\`.

A comment counts as activity on its task: adding, editing or deleting one moves the task's last change (\`updatedAt\`, "Last changed by" in \`cello task get\`) to you, and the card says "Claude Code commented just now". \`cello task get CEL-12 --json\` has them as \`.task.commentCount\` and \`.task.lastCommentAt\`.

## Reactions

A reaction is an emoji on a comment: a quick answer that needs no words. The human clicks 👍 under your "Shall I merge it?" instead of typing "yes". You can react too:

\`\`\`bash
cello task react CEL-12 last 👍              # on the human's newest comment on CEL-12
cello task react CEL-12 01JD2X7Q8M4K5N6P7R8S9T0V1W ✅   # on one comment, by its id
cello task react CEL-12 last 👍 --remove     # take it back
\`\`\`

- **Which comment:** \`last\` is the human's newest comment on the task. For any other comment, pass its id: \`cello task get CEL-12\` prints it after each comment's author (\`Ana Souza · 5m ago · id 01JD2X…\`), and \`--json\` has it as \`.comments[].id\`.
- **One emoji per reaction**, any emoji (skin tones and flags count as one). The board offers 👍 ✅ 👀 ❤️ 🎉 and a short picker.
- **Once per emoji:** reacting with the same emoji again changes nothing ("You had already reacted 👍 …"), and \`--remove\` takes yours back. Each party reacts on its own: the human's 👍 and your 👍 are two.
- **Not activity on the task:** a reaction doesn't move the task's last change and doesn't show in its history.
- **\`cello task get\` shows them** under each comment: \`Reactions: 👍 Ana Souza · ✅ Claude Code · T3 Code\`. In \`--json\` they're \`.comments[].reactions\`.

## Pages, docs and specs

\`\`\`bash
cello doc publish report.md --task CEL-13
# Published page "Billing audit" (version 1), linked to CEL-13, with 1 file
# http://127.0.0.1:4747/CEL/pages/billing-audit
# Link in replies (opens in Cello): cello://open?url=http%3A%2F%2F127.0.0.1%3A4747%2FCEL%2Fpages%2Fbilling-audit

cello doc publish docs/how-sync-works.md --kind doc      # explains the system, kept up to date
cello doc publish plan.md --kind spec --task CEL-15      # a plan before the work
cello doc publish - --slug m2-progress < report.md       # from stdin: pass --slug to update it later

cello doc list                       # the project's documents, newest first
cello doc list --kind spec
cello doc get billing-audit          # the markdown back, to continue from it
cello doc get billing-audit --version 1
cello doc archive billing-audit      # hidden from the Docs tab; the link keeps working
\`\`\`

- **Which kind?** A page is about a moment, a doc is about the system, and a spec is a plan.
- **The title** is the frontmatter \`title:\`, the first \`#\` heading, or \`--title\`.
- **The summary** is the frontmatter \`summary:\`, the first paragraph, or \`--summary\`.
- **What renders:** \`##\` and \`###\` headings become the page's section list. Tables, code blocks, \`\`\`\` \`\`\`mermaid \`\`\`\` diagrams, \`\`\`\` \`\`\`diff \`\`\`\` blocks (as diff views, see Showing a change) and images all render. A linked video plays inline, whether it's linked as an image (\`![The demo](demo.mp4)\`) or a plain link (\`[demo.mp4](demo.mp4)\`); its link text is its caption.
- **Task keys** (e.g. CEL-12) link to the task, with its live status, so a progress table never goes stale. Keys of unknown tasks, and keys in backticks or code blocks, stay plain.
- **Files go up with the page:** every file the markdown links by a path (relative to the markdown file, or absolute) goes up with it, as an image or a plain link: images, videos (MP4, WebM, MOV) and text files (txt, log, md, csv, json, cast, diff, patch; a linked \`.diff\` or \`.patch\` opens as a diff view, see \`cello task submit\`). \`--asset\` uploads a file the markdown doesn't link.
- **A linked file that can't go up** (it isn't there, or it's a type Cello doesn't store, like a PDF) gets a warning, and the page still publishes. The page shows that link as a missing file instead of following it, so fix the path and publish again:

  \`\`\`
  $ cello doc publish scope.md
  Warning: demo.mp4 isn't there (/Users/lnmunhoz/projects/cello/reports/demo.mp4), so the page shows that link as a missing file.
  Published page "Palette scope" (version 1), with 1 file
  http://127.0.0.1:4747/CEL/pages/palette-scope
  Link in replies (opens in Cello): cello://open?url=http%3A%2F%2F127.0.0.1%3A4747%2FCEL%2Fpages%2Fpalette-scope
  \`\`\`
- **Two links come back:** the page's address, and its \`cello://\` link, the one to put in your replies (see Showing things to the human). \`--json\` has both, as \`url\` and \`link\`.
- **Publishing the same file again** updates the page and keeps the old version, and the link never changes.
- **Publish reports, plans and summaries here,** not as Claude artifacts: the human reads them next to the tasks.

## Showing things to the human

**Everything you show the human goes into Cello, never into another tool's page** (a claude.ai artifact, a gist, a pastebin): reports, plans, comparisons, evidence, video and screenshot galleries. They read them next to the task, and they're backed up with the board.

\`\`\`bash
cello doc publish evidence.md --task CEL-12 --kind page   # images inline; linked videos and files go up too
cello open evidence                      # opens the page in the board's side panel, and prints its cello:// link
cello open CEL-12                        # focuses the app on a task
cello open --print evidence              # just the link, for your reply; opens nothing
\`\`\`

\`cello open\` takes a page's slug (looked up in the working folder's project, or \`--project\`), a page's address, or a task key in capitals, and prints the link it opened:

\`\`\`
$ cello open evidence
Opened http://127.0.0.1:4747/CEL/pages/evidence in Cello.
Link in replies (opens in Cello): cello://open?url=http%3A%2F%2F127.0.0.1%3A4747%2FCEL%2Fpages%2Fevidence
\`\`\`

- **In replies, link pages with the \`cello://\` link, never the http one.** The human reads your replies in Claude's desktop app, where clicking an http link opens Claude's own built-in browser, outside Cello. A \`cello://\` link opens the page in Cello's side panel, next to the board. \`cello doc publish\` and \`cello open\` both print it, so never build or URL-encode one by hand. Write it as a markdown link with a readable name: \`[Billing audit](cello://open?url=http%3A%2F%2F127.0.0.1%3A4747%2FCEL%2Fpages%2Fbilling-audit)\`. A task is \`cello://CEL-12\`.
- **A dev build of Cello prints \`cello-dev://\` links.** There are two Cellos: the one people download (Cello.app, \`cello://\`) and Cello Dev, built from the Cello repo on the owner's Mac (Cello Dev.app, and the \`cello\` that \`bun run release\` deploys). Each \`cello\` prints its own app's scheme, so its links open its own app even with both installed. Put in your reply exactly what the command printed:

  \`\`\`
  $ cello open CEL-12          # the dev cello
  Opened CEL-12 in Cello.
  Link in replies (opens in Cello): cello-dev://CEL-12
  \`\`\`

  \`cello open\` takes either scheme as input and prints its own.
- **Slugs are lower case,** so \`cello open cel-12\` looks for a page called cel-12; write a task's key in capitals (\`CEL-12\`).
- **A slug that isn't a page** fails before anything opens (\`No document CEL/evidnce\`); \`cello doc list\` lists them.
- **When nothing can open it** (the desktop app isn't installed), the command fails and still prints the link.
- **\`--json\`** prints \`{ "link", "url", "opened" }\` (\`url\` is null for a task).
- **Where it opens.** A Cello page or doc (\`/KEY/pages/<slug>\`) opens in the board's own side panel, docked on the right like the task panel, in the page reader, with buttons to expand it to a full page and to close it. So does a text file on the board (a transcript, a test log, \`.md\`, \`.json\`, \`.csv\`: shown as text, with Copy and Download). The app's built-in browser panel is only for outside sites (claude.ai, GitHub, a dev server). In a plain browser tab, Cello pages open in the same side panel. When a task is open in the side panel, the task moves to the main area and the page opens beside it, so neither covers the other; closing the page docks the task again. In a narrow window (under 768 px) there's no room for both, so the page covers the task until it's closed. Whatever the side panel shows is in the board's address (\`?viewer=/CEL/pages/notes\`), so a reload keeps it (going to another tab or project closes it), and a page or task opened from the side panel gets a Back button (and ⌘[) that returns to what was there before.
- This holds even when your own global instructions say to use artifacts: in a Cello project, the project's rule wins.
- Use their browser only when the desktop app isn't running.

### Showing a change

When the human asks what you changed, or a comment or page needs the code itself, show it as a diff: put the output of \`git diff\` in a \`\`\`\` \`\`\`diff \`\`\`\` block (\`\`\`\` \`\`\`patch \`\`\`\` works too). Cello draws it as a diff view, the one attached \`.diff\` files get: a section per file with its +/- counts, added lines green and removed lines red, old and new line numbers, long lines wrapped, a **Show as** choice of Unified, Split (when there's room) and Raw, and a Copy button.

\`\`\`\`bash
cello task comment CEL-12 --body-file - <<'EOF'
Moved the empty state into its own component. The diff:

\`\`\`diff
diff --git a/apps/web/src/board/Column.tsx b/apps/web/src/board/Column.tsx
index 3f2a9c1..8b7d4e0 100644
--- a/apps/web/src/board/Column.tsx
+++ b/apps/web/src/board/Column.tsx
@@ -40,3 +40,3 @@ export function Column({ status }: Props) {
   const tasks = useTasks(status)
-  if (tasks.length === 0) return <p>Nothing here</p>
+  if (tasks.length === 0) return <EmptyState status={status} />
   return <List tasks={tasks} />
\`\`\`
EOF
\`\`\`\`

- **Keep git's file headers** (\`diff --git\`, \`---\`, \`+++\`): each file gets its own section, named, with its counts. Paste what git prints; to show only some files, \`git diff -- <path>\`. Don't retype hunks.
- **A hunk alone works too** (only \`@@\` lines, or bare \`+\`/\`-\` lines): it's coloured, with line numbers when an \`@@\` line gives them, but it has no file name. Use it for a few lines in passing.
- **Long diffs go in a file.** Over about 200 lines, put it in a \`.diff\` file (\`git diff main...HEAD > CEL-12.diff\`) linked from a page (\`cello doc publish\`, which takes the file up with it) and show only the hunk that matters inline.
- **Only \`\`\`\` \`\`\`diff \`\`\`\` and \`\`\`\` \`\`\`patch \`\`\`\` blocks** become diff views, plus a block with no language whose text is a whole \`git diff\`. A \`\`\`\` \`\`\`ts \`\`\`\` or \`\`\`\` \`\`\`text \`\`\`\` block stays code, even when a diff is in it.

## The background service

On macOS, Cello's server can run as a **background service**: a launchd user agent, \`dev.cello.server\`, that starts \`cello start\` when the human logs in and starts it again within 5 seconds whenever it stops. Then the server doesn't depend on the desktop app or a terminal: the human can quit the app and agents' \`cello\` commands keep working.

\`\`\`bash
cello service status               # installed? running? pid, program, data folder, port, version, log
cello service install              # write ~/Library/LaunchAgents/dev.cello.server.plist and start it
cello service install --replace    # the same, replacing what's in the way (it says what first)
cello service restart              # a clean stop, and launchd runs the binary again (bun run release does it for Cello)
cello service uninstall            # stop it and remove the plist; data and log stay
\`\`\`

- **What it runs:** the \`cello\` binary that ran \`install\`, by its absolute path with symlinks resolved. Installed from a Cello checkout, that's its build, \`apps/cli/dist/cello\` (what \`~/.local/bin/cello\` links to), so rebuilding updates what the service runs on its next restart. It gets \`CELLO_DATA_DIR\` and \`CELLO_PORT\` as they were at install (default \`~/.cello\` and 4747), plus PATH and HOME, since launchd doesn't read a shell profile.
- **Not from a worktree or a temp folder:** \`install\` refuses a \`cello\` in a git worktree (\`.claude/worktrees/\`) or a temp folder, since it can disappear and leave the service with nothing to run. Install with the one you keep (\`~/.local/bin/cello\`). \`--temporary\` installs it anyway, for trying a build.
- **Its log:** \`<data folder>/logs/server.log\`, with the one before it as \`server.log.1\` once it passes 5 MB (checked at each install and restart). \`cello service status\` prints its last 10 lines, which is where to look when the service keeps stopping.
- **One server per data folder** still holds. \`install\` refuses while a server started another way (a terminal's \`cello start\`, the desktop app) holds the data folder, and names it:

  \`\`\`
  Cello is already running for /Users/me/.cello (pid 51234, http://127.0.0.1:4747), outside the service. Stop it first
  (Ctrl-C in its terminal, or quit the desktop app and pick Stop), or run \`cello service install --replace\` to stop pid
  51234 and install the service in its place.
  \`\`\`

  \`--replace\` stops that pid, and only that one, and only after checking it's a Cello server: its command is a \`cello … start\`, it is the process listening on the lock's port (when \`lsof\` is there to tell), and that port answers as Cello. A lock whose pid runs something else (a server that died, its pid since reused) is reported and never touched, and so is one naming pid 0, 1 or a negative pid: delete \`server.lock\` if no Cello server runs for that folder.
- **One service per user.** Installing again with the same binary, data folder and port is fine: it unloads the running one first. Installing one that runs another binary, data folder or port refuses and names both; \`--replace\` replaces it.
- **If launchd won't load it,** install puts the old plist back (kept as \`dev.cello.server.plist.bak\` meanwhile) and loads it again, or removes the new one when there was none. It says whether a server was stopped on the way, and that \`cello start\` runs Cello meanwhile.
- **A plist pointing at a binary that's gone** (the repo moved, the build was deleted): \`status\` says so, and \`restart\` refuses. Build it again, or run \`install\` again with the cello you want it to run. The desktop app then starts its own server and says in its menu why the service didn't start.
- **Restart is a clean stop:** launchd sends the server SIGTERM (\`launchctl kill SIGTERM\`; never \`kickstart -k\`, which can kill it mid-write), KeepAlive starts the program again, and \`restart\` waits up to 30 s for the new server to answer and prints its pid. A service that isn't running is started instead.

  \`\`\`
  $ cello service restart
  Restarted the background service: launchd started \`/Users/me/cello/apps/cli/dist/cello start\` again (pid 51302), and it answers on http://127.0.0.1:4747.
  \`\`\`
- **Deploying with the service installed:** in the Cello repository, \`bun run release\` does it (it backs up, puts the new \`cello\` in place, then restarts the service; see \`docs/releases.md\` there). By hand: \`cello backup\`, replace the binary, then \`cello service restart\`. Without the service, restart \`cello start\` by hand as before.
- **The desktop app** joins the service whenever it's installed and never stops it when it quits. Without the service, the app starts its own server, and the first time the human quits it asks once: **Keep Running** (the server restarts on its own and stays up until the Mac restarts; if it doesn't come up, the app says so and stays open), **Stop Server**, or **Install Background Service**. It remembers Keep or Stop (in \`server-on-quit.json\` in the app's user data folder; deleting it brings the question back). The app menu says which it is: "Server: background service (pid 44568)" when launchd's job is the server it uses, "Server: started by this app (pid …)" or "Server: started outside the app (pid …)".
- **Agents:** \`cello service status\` is safe to run any time, to see why Cello isn't answering. \`install\`, \`restart\` and \`uninstall\` change the human's machine: run them only when they ask. Tests never run them against the real \`~/Library/LaunchAgents\` or launchctl: they use a temp HOME and a fake \`launchctl\` on PATH.

## Backups

The server backs up its data folder every day: the database and every evidence file (videos, screenshots, page images), into \`~/.cello/backups/<YYYYMMDD-HHMMSS>/\`.

\`\`\`bash
cello backup                     # take one now: prints the folder, its size, files linked vs copied
cello backup --json              # the same as JSON
cello backup list                # id, when, kind, size and file count, newest first
cello restore 20261115-120000    # only when the human asks, with Cello stopped
\`\`\`

- **When:** when the server starts, if the newest daily backup is 24 hours old (or there's none), then every 24 hours. Take one by hand before something risky.
- **Small:** files unchanged since the previous backup are hard links to it, so a backup only adds what changed.
- **With or without a server:** \`cello backup\` and \`cello backup list\` ask the server on \`CELLO_PORT\`. When none answers, they work on \`CELLO_DATA_DIR\` (\`~/.cello\` by default) directly; \`cello backup\` then holds the data folder's lock while it copies, as a server would.
- **What's kept:** the newest 14 of each kind, counted apart: **auto** (the daily ones), **manual** (\`cello backup\`) and **safety** (the copy of the current state that restore takes first). Taking many manual backups never pushes out the daily history or the undo for a restore. Only Cello's own folders (a \`YYYYMMDD-HHMMSS\` name and a manifest.json) are ever pruned; anything else in \`backups/\` is left alone.
- **Restore** replaces the database and evidence files with a backup's. Stop Cello first (Ctrl-C where \`cello start\` runs, or quit the desktop app): it refuses while a server runs. It takes a safety backup of the current state first ("before restoring <id>" in the list), so restoring that one undoes it. **Agents run \`cello restore\` only when the human asks.**

## Which build is running

Each build of Cello knows the commit it was built from. When the human asks whether their Cello has a change yet, compare that commit with the merge:

\`\`\`bash
cello --version        # the CLI: 0.2.0 (build c602f25)
cello builds --limit 1 # the server: #14  build c602f25  Cello 0.2.0  live since 2026-11-15 18:19, for 2 h 41 min  running
git merge-base --is-ancestor <merge commit> c602f25 && echo "it's in"
\`\`\`

- Under each build are the commit subjects merged since the build before it (see Every build so far). The sidebar's footer shows the same line, "Cello 0.2.0 · build c602f25 · live since 18:19", and a click lists those changes.
- After a new build is started, open tabs and the desktop app notice it the next time they reconnect: they show "Cello was updated · Reload" and reload by themselves after a few seconds, unless the human is typing.
- \`build dev\` means the commit is unknown: a build made outside a git checkout without \`CELLO_BUILD_COMMIT\`.

### Every build so far

The server records each build the first time it starts on it, so the board keeps a history of every deploy. \`cello builds\` lists it, newest first; the human sees the same on the **Builds** page (Settings → Builds, or "See all builds →" in the footer's popover).

\`\`\`bash
cello builds
# #14  build 9afd602  Cello 0.2.0  live since 2026-11-15 18:19, for 2 h 41 min  running
#     merge: needs input on a task (CEL-47)
#     merge: build history, one click from the footer (CEL-50)
# #13  build c602f25  Cello 0.2.0  live since 2026-11-15 12:02, for 6 h 17 min
#     merge: the task panel's layout (CEL-49)
\`\`\`

- Each build has a number (#1 is the first one this data folder recorded), its commit, when it went live and how long it was live (until the next build went live). \`running\` marks the one the server runs now.
- Under each build are the commits merged since the build before it: the first-parent subjects, so merges, which name their tasks. Use it to answer "is CEL-47 deployed yet?" or "what did the last deploy bring in?".
- Restarting the same build adds nothing; a rebuild at the same commit is a new build with no changes.
- The changes come from git when the server can read the checkout it was built from; otherwise from the list the web build carries (what changed since the build before it in the same folder).
- A dev server (Vite serving the app) records no builds. \`--limit\` and \`--before\` page through a long history; \`--json\` gives \`builds\`, \`running\` and \`next\`.

## Identity and environment

Every \`cello\` command sends its source: the tool it was run from, read from the variables that tool sets. The board names it on each change, comment and history line, and its cursor plays each change on the board. Nothing per conversation is stored.

| The environment has | The source is |
| --- | --- |
| \`T3CODE_THREAD_ID\` (set by T3 Code in every thread's shell) | "Claude Code · T3 Code" when Claude Code runs there, "Codex · T3 Code" for Codex, else "T3 Code" |
| \`CLAUDECODE\`, \`CLAUDE_CODE_ENTRYPOINT\` or \`CLAUDE_CODE_SESSION_ID\` (set by Claude Code) | "Claude Code · <where>": where from \`CLAUDE_CODE_ENTRYPOINT\` ("Terminal", "Claude desktop", "IDE · VS Code"), with the terminal app from \`TERM_PROGRAM\` ("Terminal · WezTerm") |
| \`CODEX_THREAD_ID\` or \`CODEX_SANDBOX\` (set by Codex) | "Codex" |
| none of these | "CLI" |

A change made on the board has no source: it's the human's, and reads "You" there.

| Variable | What it does |
| --- | --- |
| \`CELLO_PORT\` | The server's port, 4747 by default. Dev servers and tests use other ports. |
| \`CELLO_DATA_DIR\` | \`cello start\`'s data folder, \`~/.cello\` by default. |
| \`CELLO_WEB_DIR\` | A built web app (\`vite build\`'s folder) for \`cello start\` to serve instead of its own. It serves **every file in that folder** to anything that can reach the port, so point it only at a build. Without an \`index.html\` there, \`cello start\` says so on stderr and serves its own app. Tests use it to serve two builds. |
| \`CELLO_BUILD_COMMIT\` | The commit a build records, when it's made outside a git checkout (Docker): a commit hash (7 to 40 lowercase hex characters); anything else is ignored. \`vite build\`, \`bun run build\` and \`cello\` from source otherwise read the checkout's HEAD. |

\`cello context\` prints the source you're credited as, on its \`You\` line.

Agents never open, copy or change anything in \`~/.cello\` directly. Everything goes through \`cello\`.

## When something fails

Every error is one sentence that says what to do next. The usual ones:

| The message says | What it means | What to do |
| --- | --- | --- |
| Cello isn't running on 127.0.0.1:4747 | The human's server is down. | Run \`cello service status\`: it says whether the background service is installed and shows its log's last lines. Tell the human what it says. Don't start one against \`~/.cello\` yourself unless they ask. |
| This board (…) was opened by a newer Cello (migration …); this cello is v…. Update Cello, or use another board. Nothing was changed. | \`cello start\` (or the desktop app's server) refused a data folder whose database a newer Cello already migrated. It wrote nothing. | Tell the human: they update this Cello, or point it at another board (the desktop app's Settings → Board). Never delete or edit the database to get past it. |
| Cello is already running for … (pid …), outside the service | \`cello service install\` found a server started another way holding the data folder. | Stop that server first, or \`cello service install --replace\` to stop that pid and install. Only when the human asked for the install. |
| The background service isn't installed | \`cello service restart\` with no service set up. | \`cello service install\` sets it up (when the human asks); without it, restart \`cello start\` by hand. |
| The service's program … doesn't exist any more | The plist points at a \`cello\` binary that was moved or deleted. | Build it again (\`bun run build\` in \`apps/cli\`), or run \`cello service install\` with the cello it should run. |
| \`cello service\` runs Cello as a macOS launchd service, and launchctl isn't on the PATH | Not macOS (or a PATH without \`/bin\`). | Run \`cello start\` yourself instead. |
| …/server.lock names pid …, which is running but isn't a Cello server | \`cello service install\` found a lock whose process isn't a Cello server (a server died and its pid was reused). Nothing was stopped. | If no Cello server runs for that folder, delete the \`server.lock\` it names, then install again. |
| The background service already runs … Installing would replace it with … | An installed service runs another binary, data folder or port. | Only when the human wants it replaced: \`cello service install --replace\`. |
| … is in a temp folder or a git worktree | \`cello service install\` from a worktree's or a temp folder's build. | Install with \`~/.local/bin/cello\`; \`--temporary\` only to try a build. |
| launchctl couldn't load the service: … | launchd refused the plist. The old one is back in place if there was one. | Do what it says: \`cello start\` runs Cello meanwhile; \`cello service status\` and the log say why. |
| The service's server was stopped, but no new one answered on … | \`cello service restart\` stopped the server and none came back within 30 s. | \`cello service status\` and the log say why; \`cello start\` runs Cello meanwhile. Tell the human. |
| Cello on 127.0.0.1:4747 closed the connection before answering | The server stopped or restarted (a deploy) while your command ran. A change it had started still went through. | Look before you redo it: \`cello task get CEL-12\` shows whether the move, edit or comment landed. A rerun is a new command, so running it blindly can do it twice. |
| No task CEL-99 · No status named … · No label named … | A typo, or something that doesn't exist. | The message lists the real names. |
| No label named "bord" (did you mean board?). Nothing was changed. | \`cello task label\` named a label that doesn't exist; the task wasn't touched. | Use the right name, or make the label with \`cello label create\` first. |
| There's already a label named "board" · …an archived label named "ui" | Label names are unique in a project, ignoring case, and archived labels keep theirs. | Use the label that's there; \`cello label list\` shows them all. |
| It was changed by … in the meantime | Someone changed the task while you were acting. | Run the command again. |
| merging is set by the human's Approve in a project that merges after approval | You tried to set Approved · merging yourself. | Leave it: Approve sets it. |
| A reaction must be one emoji, like 👍 | \`cello task react\` got text, or several emoji. | Pass one emoji. |
| No comment 01JD… on CEL-12 · Ana Souza hasn't commented on CEL-12 yet | The comment id isn't on that task, or \`last\` found no comment from the human. | \`cello task get CEL-12\` shows each comment with its id. |
| This folder isn't in a git repository | The CLI can't work out the project. | Pass \`--project KEY\`. |
| No project is linked to /path | This repository isn't a Cello project yet. | Set it up: \`cello init\` (see Set up a repo for Cello), or pass \`--project KEY\`. |
| The key THAI is taken by ThaiLookup | \`cello init --key\` named a key another project has. | Pick another key, or leave \`--key\` out and Cello picks a free one. |
| --key builds won't do: a key can't be BUILDS, the address of Cello's Builds page | The key is a word the board uses for its own pages (BUILDS, SETTINGS, REVIEW, AGENTS, ASSETS, ICONS, ATTACHMENTS, RPC), so the project's board would be hidden. | Pick another key, or leave \`--key\` out. |
| … is already used by Old Cello (archived), so it can't be linked again | An archived project holds this repo's folder. | Ask the human. |
| Several projects use this folder (A, B) | More than one project was linked to this repo. | Pass \`--project KEY\`, and tell the human. |
| Ana Souza set unit (\`bun run test\`), so an agent can't change it | You tried to set or unset a testing-profile field the human set. Nothing in that command was changed. | If it's wrong, say so in a comment on your task. |
| Unknown field "deploy". Fields: install, unit, … | Not a testing-profile field. | Use one of the names it lists (see The testing profile). |
| Project CEL is set up, but the next step failed: … | \`cello init\` made or found the project; inspecting the repo or \`--agents-md\` then failed. | Fix what the message says, then run the same \`cello init\` again: it skips what's done. |
| Cello is running for …, and restore only runs while it's stopped | \`cello restore\` runs only while no server does. Nothing was changed. | The human stops Cello, then runs it again. |
| No backup 20261115-120000 in … | That backup id doesn't exist. | \`cello backup list\` shows the real ones. |
| The backup failed (…) | The disk is full, or a file in \`assets/\` can't be read. Nothing was saved. | Tell the human, with the message. |
| The restore of … failed while … | The disk or a file got in the way. The sentence says whether anything changed, the safety backup's id and, if needed, where the data was kept. | Tell the human, with the message. Don't start Cello if it says not to. |

## Command reference

<!-- cli-reference:start -->
Generated from the CLI's own \`--help\` by \`bun run docs:cli\`. Don't edit it by hand: change the command's descriptions in \`apps/cli/src/cli.ts\` and run that.

### cello context

Start here: the project, its statuses, labels and open milestones, who you are (the tool you run it from) and recent activity, each change with where it came from. When this folder is the project's repo and the "Tracking work in Cello" section in its AGENTS.md (or CLAUDE.md) is older than this cello's, it says so in one line: \`cello init --agents-md\` brings it up to date. It only reads the file.

\`\`\`
cello context [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello init

Make the git repository you're in a Cello project: creates it with this repo's path (the main checkout's, from a worktree), named after the folder, with a free key made from the name, and prints its key and board URL. In a repo that's already a project it says which one and changes nothing. Then it inspects the repo (test runner, typecheck, e2e tool, how to start the app, and ffmpeg, Docker and Playwright's browsers on this machine), prints a readiness report per kind of evidence with what to do about what's missing, and writes what it found into the project's testing profile where a field is empty or was detected before, clearing detected values it no longer finds. --agents-md does the rest of the setup; it is safe to run again.

\`\`\`
cello init [flags]
\`\`\`

| | |
| --- | --- |
| \`--name string\` | The project's name. Default: the repository's folder name. |
| \`--key string\` | Its task key: 2 to 10 letters or digits, starting with a letter (THAI gives THAI-1, THAI-2…). Default: one made from the name that no project has. |
| \`--workspace string\` | The workspace to put it in, by name. Default: the first one. |
| \`--agents-md\` | Also add the "Tracking work in Cello" section to this checkout's AGENTS.md (CLAUDE.md when there's no AGENTS.md), or bring the one there up to date. |
| \`--replace\` | With --agents-md: swap an old "Tracking work in Cello" section that has lines Cello didn't write for Cello's current one (the old file is kept as .bak). Without it, such a section is left as it is. |
| \`--skip-detect\` | Don't inspect the repo: no testing report, and the testing profile is left as it is. |
| \`--json\` | Print JSON: created, project, url, testing ({ detection: { stack, packageManager, tools, fields, unresolved ([{ field, why }]: found but not settled, so not written), readiness }, written, kept, cleared (detected fields this run didn't find, so removed) }), profile (the testing profile after it) and agentsMd ({ file, changed, change: added, updated, replaced, unchanged, customised or foreign, backup, diff }), each null when not asked for or not reached, and error when detection or --agents-md failed. |

### cello profile

Show the project's testing profile: how to install, run the unit tests and typecheck, start the app, run each e2e surface and where its videos and screenshots land, and what evidence to bring. Each field says who set it (detected by \`cello init\`, an agent, or the human) and when. It's current best knowledge, not a fixed config: \`cello profile set\` fixes a field.

\`\`\`
cello profile <subcommand> [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello profile set

Set one field of the testing profile. Do it when a command in the profile fails or the repo changed (a new script, port or e2e tool), and say so on the card. Setting the value it already has confirms it. The CLI can't change a field the human set: say so in a comment on your task.

\`\`\`
cello profile set [flags] <field> <value>
\`\`\`

| | |
| --- | --- |
| \`field string\` | The field: install, unit, typecheck, ui.runsIn (local or docker), app.start, app.url, e2e.<surface>.run, e2e.<surface>.videos, e2e.<surface>.screenshots (surface: web, desktop, …), evidence.ui, evidence.cli, review.env or never.touch. |
| \`value string\` | Its new value, e.g. "bun run test"; quote it when it has spaces. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello profile unset

Remove a field from the testing profile, when it no longer applies (the e2e surface is gone, the app has no dev server). The CLI can't unset a field the human set.

\`\`\`
cello profile unset [flags] <field>
\`\`\`

| | |
| --- | --- |
| \`field string\` | The field: install, unit, typecheck, ui.runsIn (local or docker), app.start, app.url, e2e.<surface>.run, e2e.<surface>.videos, e2e.<surface>.screenshots (surface: web, desktop, …), evidence.ui, evidence.cli, review.env or never.touch. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello task list

Tasks in the current project: Todo and In Progress unless --status picks another.

\`\`\`
cello task list [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |
| \`--status string\` | Only this status, by name (e.g. Backlog, Done). Without it: Todo and In Progress. |
| \`--label string\` | Only tasks with this label. |
| \`--milestone string\` | Only tasks in this milestone, by name; none for tasks without one. |

### cello task get

One task in full: description, labels, milestone, pages, comments, and its history, each change with where it came from.

\`\`\`
cello task get [flags] <key>
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`--json\` | Print JSON for scripts. |

### cello task create

Create a task in the current project (Todo unless --status says otherwise).

\`\`\`
cello task create [flags] <title>
\`\`\`

| | |
| --- | --- |
| \`title string\` | The task's title, in quotes. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |
| \`--description string\` | The description, in markdown. |
| \`--body-file string\` | Read the description from a file; - is stdin. |
| \`--status string\` | Status by name. Default: the first visible one (Todo). Backlog for ideas that still need discussing. |
| \`--priority string\` | urgent, high, medium, low or none. |
| \`--label string\` | A label name; repeat it, or separate names with commas. |
| \`--milestone string\` | An open milestone of the project, by name (\`cello milestone list\`); none for no milestone. |
| \`--parent string\` | Parent task key. |

### cello task edit

Change a task's title, description, priority or milestone; only the flags you give change.

\`\`\`
cello task edit [flags] <key>
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`--title string\` | A new title. |
| \`--description string\` | A new description, in markdown; replaces the old one. |
| \`--body-file string\` | Read the new description from a file; - is stdin. |
| \`--priority string\` | urgent, high, medium, low or none. |
| \`--milestone string\` | Put it in this open milestone, by name; none takes it out. |
| \`--json\` | Print JSON for scripts. |

### cello task move

Move a task to a status by name.

\`\`\`
cello task move [flags] <key> <status>
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`status string\` | The status's name, e.g. Todo or Backlog; any case. |
| \`--json\` | Print JSON for scripts. |

### cello task label

Add and remove a task's labels by name in one change: \`cello task label CEL-12 +board -ui\`. Unknown names are refused with close matches; nothing is created.

\`\`\`
cello task label [flags] <key> [<changes...>]
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`changes... string\` | +name adds a label, -name removes one; as many as you like, e.g. +board +cli -ui. Names match in any case. (optional) |
| \`--json\` | Print JSON for scripts. |

### cello task comment

Add a markdown comment to a task: progress, a question, an answer to the human. --attach adds screenshots.

\`\`\`
cello task comment [flags] <key> [<text>]
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`text string\` | The comment, in quotes; markdown renders on the card. (optional) |
| \`--body-file string\` | Read the comment from a file; - is stdin. |
| \`--attach string\` | An image (PNG, JPEG, GIF, WebP or AVIF) shown under the comment as a thumbnail; repeatable. |
| \`--json\` | Print JSON for scripts. |

### cello task react

React to a comment with an emoji: a quick answer that needs no words (👍 to the human's "go ahead"). Once per emoji; --remove takes it back.

\`\`\`
cello task react [flags] <key> <comment> <emoji>
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`comment string\` | The comment's id (\`cello task get\` shows it after each comment's author), or \`last\` for the human's newest comment on the task. |
| \`emoji string\` | One emoji, e.g. 👍 ✅ 👀 ❤️ 🎉. |
| \`--remove\` | Take your reaction with that emoji back instead. |
| \`--json\` | Print JSON for scripts. |

### cello label list

The project's labels: each one's colour and how many of its tasks carry it, under its group, then the archived ones. Other projects' labels aren't listed.

\`\`\`
cello label list [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello label create

Make a label in the project (each project has its own labels). A name already taken in the project, in any case and by archived labels too, is refused; another project may use the same name.

\`\`\`
cello label create [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The label's name; any case. |
| \`--color string\` | A colour like "#3B82F6" (quoted, so the shell keeps the #). Default: one picked from the name. |
| \`--group string\` | What the label says about a task: kind, area, milestone, none (none is shown as Other; "other" works too). The Issues tab's filter groups labels by it. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello label update

Recolour, rename or regroup a label. Every task carrying it shows the change.

\`\`\`
cello label update [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The label's name; any case. |
| \`--color string\` | A colour like "#3B82F6" (quoted, so the shell keeps the #). |
| \`--name string\` | A new name for the label. |
| \`--group string\` | What the label says about a task: kind, area, milestone, none (none is shown as Other; "other" works too). The Issues tab's filter groups labels by it. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello label archive

Archive a label: it disappears from cards, pickers and \`cello context\`, and can't be added to tasks any more. Tasks keep the link underneath, out of sight, and its name stays taken. Only this project's label: another project's label of the same name stays.

\`\`\`
cello label archive [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The label's name; any case. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello milestone list

The project's milestones in order: each one open or closed, how far along (done of total, Canceled not counted), its target date and goal.

\`\`\`
cello milestone list [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello milestone show

One milestone: its goal, date and progress, then its tasks by status (archived ones left out).

\`\`\`
cello milestone show [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The milestone's name; any case. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello milestone create

Make a milestone in the project, last in its order. A name already taken in the project, in any case, is refused; another project may use the same name.

\`\`\`
cello milestone create [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The milestone's name; any case. |
| \`--goal string\` | What it's for, in one line (markdown). |
| \`--due string\` | Its target date, like 2026-12-01; none clears it. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello milestone edit

Rename a milestone, change its goal or target date, or move it in the project's order.

\`\`\`
cello milestone edit [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The milestone's name; any case. |
| \`--name string\` | A new name for the milestone. |
| \`--goal string\` | What it's for, in one line (markdown). |
| \`--due string\` | Its target date, like 2026-12-01; none clears it. |
| \`--before string\` | Move it right before this milestone in the order. |
| \`--after string\` | Move it right after this milestone in the order. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello milestone close

Close a milestone when its work is done. Its tasks stay in it.

\`\`\`
cello milestone close [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The milestone's name; any case. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello milestone reopen

Reopen a closed milestone, so tasks can go in it again.

\`\`\`
cello milestone reopen [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The milestone's name; any case. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello doc publish

Publish a markdown report, plan or summary as a page in Cello and print its URL, and the cello:// link to put in replies.

\`\`\`
cello doc publish [flags] <file>
\`\`\`

| | |
| --- | --- |
| \`file string\` | The markdown file, or - to read it from stdin. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |
| \`--title string\` | Default: the frontmatter title:, the first # heading, or the file name. |
| \`--slug string\` | The page's slug (its URL); publishing to it again updates it. Default: the page this file went to before, else one from the title. |
| \`--kind string\` | page (the default), doc or spec. |
| \`--summary string\` | Default: the frontmatter summary:, else the first paragraph. |
| \`--task string\` | Link the page to a task, e.g. CEL-12; repeat it, or separate keys with commas. |
| \`--asset string\` | Another file to upload with it (files the markdown links go up by themselves); repeatable. |

### cello doc list

The project's docs, specs and pages, newest first.

\`\`\`
cello doc list [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |
| \`--kind string\` | page (the default), doc or spec. |

### cello doc get

Print a page's markdown, to read it back or continue from it.

\`\`\`
cello doc get [flags] <slug>
\`\`\`

| | |
| --- | --- |
| \`slug string\` | The page's slug, e.g. billing-audit. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |
| \`--version integer\` | An older version, by number. |

### cello doc archive

Hide a page from the Docs tab; its link keeps working, and publishing it again brings it back.

\`\`\`
cello doc archive [flags] <slug>
\`\`\`

| | |
| --- | --- |
| \`slug string\` | The page's slug, e.g. billing-audit. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello open

Open a page or a task in Cello's desktop app, and print its cello:// link: the link to put in replies, never the http one.

\`\`\`
cello open [flags] <target>
\`\`\`

| | |
| --- | --- |
| \`target string\` | A page's slug (billing-audit), its address (http://127.0.0.1:4747/CEL/pages/billing-audit), or a task key (CEL-12). |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |
| \`--print\` | Print the link without opening it. |

### cello search

Search the project: task keys, titles and descriptions, comments, review packets, pages and docs, and project and label names. Each word matches the start of a word, stemmed (videos finds video), and all of them must match; a task key (CEL-15) prints that task, then everything that mentions it or is on it. Results come grouped by kind, best match first, with the matched words in [brackets]. The ⌘K bar in the app runs the same search.

\`\`\`
cello search [flags] <query...>
\`\`\`

| | |
| --- | --- |
| \`query... string\` | Words to find (each matches the start of a word, all of them required), or a task key like CEL-15. |
| \`--kind string\` | Only these kinds, comma-separated: task, comment, packet, page (docs and specs too), project, label. |
| \`--limit integer\` | How many hits to print per kind, best first (1 to 50). |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print the results as JSON for scripts: query, terms, key, jump (the task a key names) and groups of hits with their matched ranges. |

### cello related

Show what is linked to a task: its parent and subtasks, the tasks that name it (in a description or comment) and the ones it names, and the pages linked to it. Run it before you plan or build, to find the pages around a task. --depth 2 adds what those tasks and pages are linked to. Archived tasks are left out.

\`\`\`
cello related [flags] <key>
\`\`\`

| | |
| --- | --- |
| \`key string\` | The task key, e.g. CEL-215. |
| \`--depth integer\` | How many steps out to look: 1 (default) is what links to the task directly; 2 adds what those tasks and pages link to. |
| \`--json\` | Print the graph as JSON for scripts: root, depth, nodes (tasks and pages) and edges between them. |

### cello guide

Print the full guide for agents: concepts, workflow, examples, errors and every command (docs/cli.md).

\`\`\`
cello guide [flags]
\`\`\`

### cello start

Run the Cello server on 127.0.0.1:4747 with data in ~/.cello (CELLO_PORT, CELLO_DATA_DIR), serving its built-in web app, or every file in CELLO_WEB_DIR when that folder has an index.html.

\`\`\`
cello start [flags]
\`\`\`

### cello service install

Run Cello's server as a macOS background service: writes the launchd user agent dev.cello.server to ~/Library/LaunchAgents/dev.cello.server.plist and loads it, so \`cello start\` runs now, at every login, and again within 5 seconds whenever it stops. It runs this cello binary (the absolute path, symlinks resolved), with CELLO_DATA_DIR (default ~/.cello) and CELLO_PORT (default 4747) as they are now, and logs to <data folder>/logs/server.log. Installing again replaces it (after a rebuild that moved, or to change the port). Refuses while another server holds the data folder.

\`\`\`
cello service install [flags]
\`\`\`

| | |
| --- | --- |
| \`--replace\` | Replace what's in the way, after naming it: a Cello server started another way (\`cello start\` in a terminal, the desktop app) that holds the data folder, which it stops by the pid in its lock, and only after checking that pid is a Cello server answering on the lock's port; and an installed service that runs another binary, data folder or port. Without it, install refuses and says what's there. |
| \`--temporary\` | Install even though this cello is in a temp folder or a git worktree (.claude/worktrees/), which can disappear and leave the service with nothing to run. For trying a build; tests use it. |

### cello service status

Show the background service: whether it's installed and running, its pid, the program and data folder it runs with, whether its server answers and which build it is, the plist and log paths, and the log's last 10 lines. Flags a plist whose program no longer exists (the repo moved or the build was deleted). Without the service, says whether a server runs anyway.

\`\`\`
cello service status [flags]
\`\`\`

| | |
| --- | --- |
| \`--json\` | Print JSON: installed, plist, program, programExists, dataDir, port, logPath, loaded, running, pid, lastExit, server ({ version, commit } or null), logTail and holder ({ pid, port } of the server holding the data folder, or null). |

### cello service restart

Restart the background service: launchd sends its server SIGTERM (the clean shutdown; never a kill), starts the program again, and this waits up to 30 s for the new server to answer, then prints its pid. A stopped service is started instead. Cello's own deploys run it from \`bun run release\` in the Cello repository, after a backup; deploying by hand: cello backup, replace the binary, then restart.

\`\`\`
cello service restart [flags]
\`\`\`

### cello service uninstall

Remove the background service: unloads it from launchd (stopping its server) and deletes its plist. The data folder and the log are left as they are.

\`\`\`
cello service uninstall [flags]
\`\`\`

### cello backup

Back up the database and every evidence file (videos, screenshots, page images) now, into <data folder>/backups/<YYYYMMDD-HHMMSS>/, and print the folder, its size and how many files were linked or copied. The server already takes one a day and keeps 14 of those; take one by hand before something risky, like a bulk change or trying a new build on your real board. Files unchanged since the previous backup become hard links to it, so a backup only adds what changed. Talks to the running server on CELLO_PORT; with none running, it backs up CELLO_DATA_DIR (default ~/.cello) itself.

\`\`\`
cello backup <subcommand> [flags]
\`\`\`

| | |
| --- | --- |
| \`--json\` | Print the backup as JSON (id, path, sizes, file counts) for scripts. |

### cello backup list

List the backups, newest first: the id (the folder name, which \`cello restore\` takes), when it was taken, its kind (auto: the daily one; manual: \`cello backup\`; safety: the copy of the current state \`cello restore\` takes first, which undoes that restore), its size (the database plus its files, counting files shared with other backups in each) and how many evidence files it holds. The newest 14 of each kind are kept. Use it to pick a backup to restore. Only Cello's own backups are listed; other folders in backups/ are left alone. Works whether or not Cello is running.

\`\`\`
cello backup list [flags]
\`\`\`

| | |
| --- | --- |
| \`--json\` | Print the backups as a JSON array, newest first, for scripts. |

### cello restore

Put a backup's database and evidence files back in place of the current ones, in CELLO_DATA_DIR (default ~/.cello). Use it when the board's data is lost or damaged. Stop Cello first (Ctrl-C where \`cello start\` runs, or quit the desktop app): restore refuses while a server holds the data folder. It first takes a safety backup of the current state (kind safety, "before restoring <id>"), so restoring that one undoes it. Agents run it only when the human asks.

\`\`\`
cello restore [flags] <id>
\`\`\`

| | |
| --- | --- |
| \`id string\` | The backup to restore: its id from \`cello backup list\`, e.g. 20261115-120000. |
| \`--json\` | Print what was restored, and the safety backup, as JSON. |

### cello builds

List the builds of Cello the server has run, newest first: each build's number, commit and version, when it went live and for how long (until the next build went live), which one is running now, and the commits merged since the build before it (merge subjects name their tasks). The server records a build the first time it starts on it; restarting the same build adds nothing. Use it to tell whether a merged task is deployed yet, or what a deploy brought in.

\`\`\`
cello builds [flags]
\`\`\`

| | |
| --- | --- |
| \`--limit integer\` | How many builds to list, newest first (1 to 200). |
| \`--before integer\` | List the builds older than this build number: the number the previous list's "Older builds" line gives. |
| \`--json\` | Print the page as JSON (builds, running, next) for scripts. |

### Flags every command takes

| | |
| --- | --- |
| \`--help, -h\` | Show help information |
| \`--version, -v\` | Show version information |
| \`--wizard\` | Start wizard mode for a command |
| \`--completions <bash\\|zsh\\|fish\\|powershell\\|sh\\|pwsh>\` | Print shell completion script (choices: bash, zsh, fish, powershell, sh, pwsh) |
| \`--log-level <all\\|trace\\|debug\\|info\\|warn\\|warning\\|error\\|fatal\\|none>\` | Sets the minimum log level (choices: all, trace, debug, info, warn, warning, error, fatal, none) |
<!-- cli-reference:end -->
`
