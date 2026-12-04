// Generated from docs/cli.md by `bun run docs:cli`; edit docs/cli.md, not this file.
// `cello guide` prints it, so agents in any repository read the same reference; `cello mcp` serves it too.
export const GUIDE = `# The cello CLI

Cello is a local task board. The \`cello\` command reads and changes it, for you and for any agent or script you run. This page has the ideas, the usual workflow, examples, the errors and every command with its flags. \`cello guide\` prints the same page.

Any change to a command, a flag, an output or a rule updates this page in the same commit. The command reference at the end comes from the CLI's own \`--help\`.

## Set up a repo

1. **Check the CLI.** \`cello --version\` prints a version. If the command isn't found, install it from a Cello checkout: it links \`apps/cli\`'s build at \`~/.local/bin/cello\`.
2. **Check the server.** \`cello builds\` lists the server's builds and marks the one it runs. If it says Cello isn't running, open the Cello desktop app or run \`cello start\`. \`cello service status\` shows whether the background service is installed, with its log.
3. **Make the repo a project.** Run \`cello init\` in the repo. It creates a project for the repo's path (the main checkout's when you're in a worktree), named after the folder, with a free key made from the name. In a repo that's already a project it says which one and changes nothing.

   \`\`\`
   $ cello init
   Created project SHOP · shop for /Users/me/projects/shop (tasks SHOP-1, SHOP-2, …)
   http://127.0.0.1:4747/SHOP
   \`\`\`

   \`--name "Thai Lookup"\` and \`--key THAI\` set the name and key. A taken key fails and names the project that has it. \`--workspace Work\` picks a workspace by name; the default is the first one.
4. **Tell your agents.** If agents should track work here, add a line to the repo's AGENTS.md in your own words, such as "Track work in Cello, project SHOP: run \`cello guide\` once, then \`cello context\`." Cello never writes to AGENTS.md.
5. **Check.** \`cello context\` shows the project.

## Concepts

The server runs on your Mac (\`cello start\`, http://127.0.0.1:4747, data in \`~/.cello\`), or on a server of your own when \`cello remote set\` points the CLI there (see "A board on another machine"). The board in the browser, the desktop app and the CLI all talk to it, and every change shows up live in each of them. This page calls the person who owns the board the human.

- **Workspace:** a group of projects that share columns and views.
- **Project:** one product, usually one git repository, with its own key (\`CEL\`). The CLI finds the project from the repository you're in; \`--project KEY\` picks another.
- **Task:** a card, keyed \`<PROJECT>-<number>\` (\`CEL-12\`). It has a title, a markdown description, a column, a priority, labels, an optional milestone, an optional parent task, comments and a history.
- **Columns:** a task's column is its only state. Nobody claims or holds a task. The columns belong to the workspace, and names match in any case. The human adds, renames, hides and deletes columns on the board, so read the real names from \`cello context\`. Each column has a kind: Backlog, Not started, Active, Done or Canceled. A new workspace starts with these:

  | Column | Kind | What it means |
  | --- | --- | --- |
  | Backlog (hidden) | Backlog | An idea that still needs discussing. Nobody builds from here. New tasks land here. |
  | Todo | Not started | Agreed and ready to build. |
  | In Progress | Active | Someone is working on it now. |
  | Done | Done | Finished. |
  | Canceled (hidden) | Canceled | It won't be done. |

  \`cello task list\` shows the columns of kind Not started and Active unless you ask for another; hidden or not doesn't matter. The board folds hidden columns. When the human deletes a column, its tasks move to a column they pick, and the task's history says so.
- **Backlog and Todo:** "add to the backlog" means \`--status Backlog\`. Todo means ready to build.
- **Label:** a name and a colour on a task. Each project has its own labels.
- **Milestone:** a goal for a project, with an optional target date. A task is in at most one. Its progress is counted from its tasks' columns.
- **Documents:** markdown published into the project's Docs tab. A page reports on finished work, a doc explains how something works and a spec plans work before it starts.
- **Source:** where a change came from. A change made on the board is the human's. A \`cello\` command is credited to the tool it runs in, read from the environment: "Claude Code · T3 Code", "Codex", or "CLI". Two Claude Code threads in the same app are the same source. See Identity and environment.
- **History:** every change is recorded with its source. \`cello task get\` shows a task's history, and \`cello context\` shows recent activity.

## Start of a session

\`\`\`
$ cello context
Project   CEL · Cello · /Users/me/projects/cello
You       Claude Code · Terminal · WezTerm
Columns   Todo · In Progress · Done (hidden: Backlog, Canceled)
Labels    feature · server · ui
Milestones  M3 6/11 done (due 2026-12-01) · M4 0/2 done

Recent activity
  2m ago   CEL-22  Ana Souza commented
  9m ago   CEL-22  Claude Code · T3 Code moved it from Todo to In Progress
\`\`\`

\`You\` is the source your changes are credited to.

## The workflow

1. **Find the task, or create it.** \`cello task list\` or \`cello search\` checks whether it exists; \`cello task create\` makes it, with the request quoted in the description.
2. **Move it** as the work goes: \`cello task move CEL-12 "In Progress"\` when you start, back to Todo with a comment when you stop, and to the column the human asks for when it's finished.
3. **Comment** progress and decisions on the card with \`cello task comment\`. Attach screenshots with \`--attach\`, or publish a page for anything longer.
4. **React** to a short go-ahead with \`cello task react CEL-12 last 👍\`.
5. **Put the key in every commit:** \`feat(web): collapsed review rows (CEL-22)\`.
6. **Publish** reports, plans and evidence as pages with \`cello doc publish --task CEL-12\`.

## Tasks

\`\`\`bash
cello task create "Sidebar: collapse and resize" --label ui --priority high \\
  --description "Drag the sidebar's edge to resize it; ⌘B collapses it."
cello task create "Idea: media library" --status Backlog --body-file - <<'EOF'
A place for promo videos and icons per project.
EOF
cello task create "Restore refuses while a server runs" --parent CEL-23 --label server,feature --milestone M3

cello task list                          # columns of kind Not started and Active
cello task list --status Backlog         # any column by name, hidden ones too
cello task list --milestone M3           # --milestone none for tasks without one
cello task get CEL-12                    # everything about one task, with comments and history
cello task get CEL-12 --json | jq -r '.task.description'

cello task edit CEL-12 --title "Sidebar: collapse, resize and remember the width"
cello task edit CEL-12 --body-file - < notes.md
cello task edit CEL-12 --milestone none
cello task move CEL-12 Todo              # any column, any case
cello task label CEL-12 +board +cli -ui  # add and remove labels in one change
cello task archive CEL-12 CEL-13         # off the board and out of lists
cello task unarchive CEL-12              # back in the column it left
\`\`\`

- **Labels and milestones must exist.** An unknown name fails with the real names and close matches, and nothing changes. Only open milestones take tasks.
- **Priority** is \`urgent\`, \`high\`, \`medium\`, \`low\` or \`none\`.
- **\`task edit\` changes only the flags you give.** The description is replaced, not added to; to add a note, comment instead.
- **"It was changed by … in the meantime"** means someone else changed the task while your command ran. Read it again and rerun.
- **Every command takes \`--json\`** and prints the whole response.

## Comments and reactions

\`\`\`bash
cello task comment CEL-12 "Found the cause: the column's min-height was missing."
cello task comment CEL-12 --body-file - < progress.md
cello task comment CEL-12 "The empty state" --attach empty.png --attach empty-dark.png

cello task react CEL-12 last 👍          # on the newest comment you didn't write
cello task react CEL-12 01JD2X7Q8M4K5N6P7R8S9T0V1W ✅
cello task react CEL-12 last 👍 --remove

cello comment edit CEL-12 last "Found it: the min-height was missing."   # your newest comment
cello comment delete CEL-12 01JD2X7Q8M4K5N6P7R8S9T0V1W
\`\`\`

- **Comments are GitHub-flavored markdown.** Tables, task lists, links and \`\`\`\` \`\`\`diff \`\`\`\` blocks render on the card. Task keys link to their task.
- **\`--attach\`** takes an image (PNG, JPEG, GIF, WebP or AVIF, up to 50 MB). Test output and videos go in a page. \`cello task get\` saves each comment's screenshots to temp files and prints their paths.
- **\`last\`** is the newest comment from another source, else the newest comment. Any other comment goes by its id, which \`cello task get\` prints after each author.
- **\`cello comment edit\` and \`delete\` touch only your own comments,** the ones from this source; there, \`last\` is your newest. Another's is refused.
- **A reaction is one emoji.** Reacting twice with the same one changes nothing. A reaction isn't activity on the task.

## Labels

\`\`\`bash
cello label list                                           # under their groups, with task counts
cello label create board --color "#5B9A74" --group area
cello label update server --color "#8D7B68"                # --name renames, --group regroups
cello label archive ui
\`\`\`

- **Names are unique in a project,** ignoring case, archived labels included. Another project can have a label of the same name.
- **Groups** are \`kind\` (feature, bug), \`area\` (board, cli), \`milestone\` or \`none\` (shown as Other). The board's filter panel uses them.
- **Archiving** hides a label from cards and pickers. Tasks keep the link, and the name stays taken.
- **Quote colours** in the shell (\`"#5B9A74"\`), since an unquoted \`#\` starts a comment.

## Milestones

\`\`\`bash
cello milestone list                                              # in order, with progress, date and goal
cello milestone show M3                                           # goal, date, progress, then its tasks by column
cello milestone create M4 --goal "Releases" --due 2026-12-01
cello milestone edit M4 --due none --before M3                    # clear the date, move it in the order
cello milestone close M4
cello milestone reopen M4
\`\`\`

Progress is done of total. Done counts as done, Canceled is left out, and Backlog is counted but shown apart. A closed milestone stays closed when one of its tasks leaves Done.

## Columns, projects and workspaces

\`\`\`bash
cello column list                                   # in order, with each one's kind, hidden ones too
cello column create Review --after "In Progress"    # Active unless --category says otherwise
cello column edit Review --name QA --hidden         # --no-hidden shows it again
cello column delete Todo --move-to Review           # one with tasks needs --move-to

cello project create "Thai Lookup" --key THAI --description "The dictionary"
cello project edit --project THAI --color "#10B981"
cello workspace create "Side projects"
cello project create Garden --workspace "Side projects"
\`\`\`

- **Columns belong to the workspace,** so every project in it shares them. A column's kind (\`backlog\`, \`unstarted\`, \`started\`, \`completed\`, \`canceled\`) decides how its tasks count: \`task list\` shows Not started and Active, and Done and Canceled close a task.
- **Deleting a column with tasks** moves them, archived ones too and in every project, to the end of \`--move-to\` first. The last column, and the last Done one, stay.
- **\`project create\`** makes a project with no repository; \`cello init\` makes the repository you're in one. The key stays when the project is renamed.

## Activity

\`\`\`bash
cello activity                     # the project's changes, newest first
cello activity --limit 20 --before 1733190000000   # the next page: the number the More: line gave
\`\`\`

A row is one change, or one person's quick run of changes to a task: when, who, what it was about and what happened.

## Search

\`\`\`bash
cello search evidence video              # every word must match the start of a word
cello search CEL-15                      # the task, then what mentions it or is on it
cello search backup --kind comment
cello search restore --kind page --limit 20
\`\`\`

\`\`\`
$ cello search evidence
Tasks (2)
  CEL-12  Done  [Evidence] on the card
  CEL-9   Todo  Record the flow
                The [evidence] goes in a page.
Comments (1 of 3)
  CEL-9  Ana Souza, 2h ago, on Record the flow
         The [evidence] video stops early.
\`\`\`

- **Search looks at** task keys, titles and descriptions, comments, pages and docs, and project and label names. Words are stemmed, so \`videos\` finds "video". Case and accents don't matter.
- **\`--kind\`** takes \`task\`, \`comment\`, \`page\` (docs and specs too), \`project\` and \`label\`, comma-separated.
- **It leaves out** archived tasks and documents, deleted comments and archived projects. Review packets that older boards hold stay in the database but not in search.
- The ⌘K bar in the app runs the same search.

## Related tasks and pages

\`\`\`bash
cello related CEL-215                    # what links to the task directly
cello related CEL-215 --depth 2          # also what those link to
\`\`\`

A link is a parent and its subtask, a page published with \`--task\`, or a task key written in a title, description, comment or page. \`cello search\` finds things by their words; \`cello related\` follows these links.

## Pages, docs and specs

\`\`\`bash
cello doc publish report.md --task CEL-13             # a page linked to a task
cello doc publish how-sync-works.md --kind doc
cello doc publish plan.md --kind spec --task CEL-15
cello doc publish - --slug m2-progress < report.md    # from stdin: --slug lets you update it later
cello doc list --kind spec
cello doc get billing-audit --version 1
cello doc history billing-audit                       # its versions, newest first
cello doc archive billing-audit

cello open billing-audit                 # opens the page in the board's side panel
cello open CEL-12                        # focuses the app on a task
cello open --print billing-audit         # prints the link only
\`\`\`

- **The title** is the frontmatter \`title:\`, the first \`#\` heading or \`--title\`. **The summary** is the frontmatter \`summary:\`, the first paragraph or \`--summary\`.
- **Files the markdown links go up with it:** images, videos (MP4, WebM, MOV) and text files (txt, log, md, csv, json, cast, diff, patch). \`--asset\` uploads a file the markdown doesn't link. A linked file that can't go up gets a warning, and the page shows that link as missing.
- **Publishing the same slug again** makes a new version, and the link stays the same.
- **Two links come back:** the http address and a \`cello://\` link. In a reply the human reads in another app, use the \`cello://\` one: it opens the page in Cello. A dev build prints \`cello-dev://\`. Use what the command printed.

### Showing a change

Put \`git diff\` output in a \`\`\`\` \`\`\`diff \`\`\`\` block, in a comment or a page, and Cello draws it as a diff view. Keep git's \`diff --git\`, \`---\` and \`+++\` lines so each file gets its own section. Over about 200 lines, save it as a \`.diff\` file, link it from a page and show only the hunk that matters inline.

## Tools for agents over MCP

\`cello mcp\` serves the board as MCP tools over stdio, for an agent that can't or shouldn't run a shell. It uses the same board, token and source as any \`cello\` command, and a call without \`project\` is about the working folder's project, as \`--project\` left out is. Add it once:

- **Claude Code:** \`claude mcp add cello -- cello mcp\`
- **Codex:** \`codex mcp add cello -- cello mcp\`
- **T3 Code:** under \`mcpServers\` in \`~/.t3/userdata/settings.json\`, \`"cello": { "command": "cello", "args": ["mcp"] }\`

There are 28 tools: \`cello_context\`, \`cello_search\`, \`cello_related\`, \`task_list\`, \`task_get\`, \`task_create\`, \`task_update\`, \`task_comment\`, \`task_react\`, \`task_archive\`, \`task_unarchive\`, \`comment_update\`, \`comment_delete\`, \`activity_list\`, \`label_list\`, \`label_save\`, \`label_archive\`, \`milestone_list\`, \`milestone_save\`, \`milestone_close\`, \`column_save\`, \`column_delete\`, \`project_save\`, \`workspace_save\`, \`doc_list\`, \`doc_get\`, \`doc_publish\` and \`doc_archive\`.

- **They answer what the matching command prints,** plus its \`--json\` shape as structured content, with the \`cello://\` links to use in replies. A failure is the command's sentence, as an error result, and a field the tool doesn't have is refused by name (pass \`column\`, not \`status\`). An unexpected error, which the CLI prints with its detail, reads only "Something went wrong on the board's side": the detail goes to the log (stderr for \`cello mcp\`, the server's log for \`/mcp\`), since it can name the server's files.
- **\`task_create\` and \`task_update\` take a list** and stop at the first item that fails, reporting what was done, what failed and what never ran. Pass each task's \`version\` from \`task_get\` to \`task_update\`, and a change made since you read it is refused.
- **\`label_save\`, \`milestone_save\` and \`column_save\` make the item** when none has that name, and change it otherwise. An archived label is changed and stays archived, as with \`cello label update\`. \`cello_context\` lists the columns.
- **\`project_save\` makes a project** when \`project\` is left out, and changes the one \`project\` names otherwise. \`workspace_save\` makes a workspace.
- **\`doc_list\` with \`slug\`** lists that page's versions, as \`cello doc history\` does.
- **Files** for \`task_comment\` and \`doc_publish\` go as \`data\` (base64) with a \`name\`, or as a \`path\` from the folder \`cello mcp\` was started in. A path that leads outside that folder, by \`..\`, an absolute path or a link, is refused, and so is a dotfile or anything in a dot-folder (\`.env\`, \`.git\`), so the board's token and other secrets stay off the board. When \`cello mcp\` runs in \`/\`, the home folder or a folder above it, no file goes up by path at all: start it in a project folder. Each file is capped like the CLI's.
- **The server's instructions** are the workflow in short. This guide is the \`cello://guide\` resource.

The machine's own commands (\`init\`, \`start\`, \`service\`, \`remote\`, \`backup\`, \`restore\`, \`builds\`, \`open\`) stay in the CLI.

The board's server also serves these tools over HTTP at \`/mcp\`, behind its token, for mcpproxy. Setup, who a change is credited to, and how that door differs: [docs/mcp.md](mcp.md).

## The background service

On macOS the server can run as a launchd user agent, \`dev.cello.server\`. It starts at login and restarts when it stops, so the server doesn't depend on the desktop app or a terminal.

\`\`\`bash
cello service status               # installed? running? pid, program, data folder, port, log
cello service install              # write the plist and start it; --replace replaces what's in the way
cello service restart              # a clean stop; launchd starts it again
cello service uninstall            # stop it and remove the plist; data and log stay
\`\`\`

- **It runs** the \`cello\` binary that ran \`install\`, by its absolute path. \`install\` refuses a binary in a git worktree or a temp folder unless you pass \`--temporary\`.
- **Its log** is \`<data folder>/logs/server.log\`. \`cello service status\` prints its last 10 lines.
- **One server per data folder.** \`install\` refuses while another server holds the folder and names it; \`--replace\` stops that pid after checking it's a Cello server.
- \`status\` is safe any time. \`install\`, \`restart\` and \`uninstall\` change the machine, so run them only when asked.
- **It's always this Mac's board**, even with a remote board set. \`install\` and \`restart\` then print one line saying the CLI points elsewhere.

## A board on another machine

The board can run on another machine, such as a home server reached over Tailscale at \`https://cello.box\`. Every command then talks to it instead of this Mac's server. [self-hosting.md](self-hosting.md) sets one up in Docker behind Caddy.

\`\`\`bash
ssh box 'sed -n "s/^CELLO_SERVER_TOKEN=//p" ~/cello-docker/.env' | cello remote set https://cello.box
                          # save the address, with the token piped from the box (never a file), and pin its root CA
cello remote status       # which board, its pinned root, its version, this cello's version
cello remote clear        # back to this Mac's server
\`\`\`

- **The setting** lives in \`~/.config/cello/config.json\` as \`{ "url": …, "token": …, "ca": … }\`. It must be mode 600; \`cello remote set\` writes it that way.
- **The root CA is pinned.** For an https board, \`cello remote set\` connects, checks the certificate, and saves the root that signed it as \`ca\`. Only a root added on this Mac (in the keychain, like Caddy's) is pinned this way, never a public CA: \`cello.box\` is a real public name, and off the tailnet whoever owns it could hold a public certificate. From then on the CLI trusts only that root for the board, never the system store, and the token goes out only over that connection. \`--ca <file>\` pins a root you give instead: the file must hold exactly one self-signed CA certificate, and a public CA's root is taken too, since you named it. Copy it over SSH, never from a plain http page. If no root qualifies, or the board doesn't answer within 10 seconds, nothing is saved. An https setting saved before pinning is refused until you run \`cello remote set\` again.
- **\`CELLO_URL\` wins over the file**, with its token from \`CELLO_TOKEN\`, else from the file when the file's address has the same origin. Pinning applies only to \`cello remote set\`: for its own board, \`CELLO_URL\` uses the file's pinned root; for any other, the root in the PEM file \`CELLO_CA\` names, else only the roots added on this Mac, never a public CA. So an unpinned https board must chain to a root added on this Mac; for a board with a public certificate (a \`*.ts.net\` name), pass its root with \`CELLO_CA\`, or \`--ca\` to \`cello remote set\`. With both \`CELLO_URL\` and \`CELLO_TOKEN\` set, a config.json that can't be used counts as no pin, unless it can't be read or may pin that same board: then the command fails rather than trust less. \`CELLO_PORT\` or \`CELLO_DATA_DIR\` makes a run ignore the file, so dev servers and tests stay local.
- **Nothing falls back to this Mac.** With the board down, every command fails with \`Can't reach the board at <url>\`, \`cello backup\` included. Nothing is queued.
- **The address is the bare origin**, \`https://host\` or \`https://host:port\`, with no path: page links already start with the project key. Plain \`http://\` is refused unless the host is this machine (\`127.0.0.1\`, \`localhost\`, \`::1\`), so the token never crosses the network in the clear. The desktop app refuses the same.
- **The token is trimmed**, and a blank one counts as missing. One with whitespace inside, a control or non-ASCII character, a quote, a comma, a semicolon or a backslash is refused, and the message never prints it.
- **The board must be on this cello's minor version or newer.** One an older minor (0.8 against a 0.9 cello) is refused, since it would drop fields it doesn't know; one only an older patch gets a warning on stderr. Both print the box's update commands ([self-hosting.md](self-hosting.md), "Update the box"). \`cello backup\`, \`cello backup list\` and \`cello remote status\` skip the check, so you can back up before updating the box.
- **\`cello restore\` always restores this Mac's data folder** and never reads the setting, so the rollback works with it still in place. On the box: \`docker compose stop cello && docker compose run --rm cello restore <id> && docker compose up -d\`.
- **Caddy's root must be trusted to pin it.** \`cello remote set\` finds it among the certificates this Mac trusts. If it fails with \`unable to get local issuer certificate\`, the root isn't in the keychain: add it there, or pass the exported root with \`--ca\`.

## Serving the board to other machines

\`cello start\` serves only this machine unless told otherwise. On the box it runs with a token:

\`\`\`bash
CELLO_HOST=0.0.0.0 CELLO_ALLOWED_HOSTS=cello.box CELLO_SERVER_TOKEN_FILE=/run/secrets/cello cello start
\`\`\`

- **It fails closed.** It refuses to start with \`CELLO_HOST\` beyond loopback, or with \`CELLO_ALLOWED_HOSTS\`, unless a token of at least 64 characters, not one character repeated, is set (\`openssl rand -hex 32\` makes one). It never prints the token.
- **Every request needs the token**: the CLI sends it as \`Authorization: Bearer <token>\`, and browsers as the \`cello_token\` cookie. A page load without it goes to \`/login\`, which asks for the token once and sets the cookie; anything else gets 401. Only \`GET\` and \`POST\` on exactly \`/login\` are open. There is no rate limit on guesses, since anyone on the tailnet could use one to lock you out; the token's length carries it.
- **Pages from other sites still get 403**, checked before the token.
- **With no token set nothing changes:** no \`/login\`, no token on any request.
- **Files go up as uploads.** The server can't read the Mac's files, so \`cello doc publish\` and \`cello task comment --attach\` send each file to \`POST /uploads?name=<file>\` first (with the token), then name it by the id it gets back. It's the same on the Mac's own board. An upload may be up to 50 MB (the CLI checks that before sending), and the uploads not yet used, the ones still arriving included, may take 500 MB together (413 past either). One left unused is deleted once it's a day old, at the next upload or the server's daily backup check. A server from before uploads (an old box, or the desktop app's bundled server) answers 404, and the CLI says the board's server is older than this cello and can't take uploads.

## Backups

\`\`\`bash
cello backup                     # take one now
cello backup list                # newest first
cello restore 20261115-120000    # only with Cello stopped, and only when the human asks
\`\`\`

- The server backs up the database and every file (videos, screenshots, page images) when it starts if the newest daily backup is a day old, then every 24 hours, into \`~/.cello/backups/<YYYYMMDD-HHMMSS>/\`.
- Files unchanged since the previous backup are hard links, so a backup adds only what changed.
- It keeps the newest 14 of each kind: auto, manual and safety. Restore takes a safety backup first, so restoring that one undoes it.

## Which build is running

\`\`\`bash
cello --version        # the CLI: 0.2.0 (build c602f25)
cello builds --limit 1 # the server's build
git merge-base --is-ancestor <merge commit> c602f25 && echo "it's in"
\`\`\`

\`\`\`
$ cello builds
#14  build 9afd602  Cello 0.2.0  live since 2026-11-15 18:19, for 2 h 41 min  running
    merge: custom columns per workspace (CEL-234)
#13  build c602f25  Cello 0.2.0  live since 2026-11-15 12:02, for 6 h 17 min
    merge: the task panel's layout (CEL-49)
\`\`\`

Each build lists the commits merged since the build before it. The server records a build the first time it starts on it, and the app shows the same list on its Builds page. \`build dev\` means the commit is unknown.

## Identity and environment

Every \`cello\` command sends its source, read from the variables the calling tool sets:

| The environment has | The source is |
| --- | --- |
| \`T3CODE_THREAD_ID\` | "Claude Code · T3 Code" when Claude Code runs there, "Codex · T3 Code" for Codex, else "T3 Code" |
| \`CLAUDECODE\`, \`CLAUDE_CODE_ENTRYPOINT\` or \`CLAUDE_CODE_SESSION_ID\` | "Claude Code · <where>", such as "Claude Code · Terminal · WezTerm" |
| \`CODEX_THREAD_ID\` or \`CODEX_SANDBOX\` | "Codex" |
| none of these | "CLI" |

| Variable | What it does |
| --- | --- |
| \`CELLO_PORT\` | The server's port, 4747 by default. Dev servers and tests use other ports. |
| \`CELLO_URL\`, \`CELLO_TOKEN\` | A board on another machine and its token, instead of \`~/.config/cello/config.json\` (see "A board on another machine"). |
| \`CELLO_CA\` | A PEM file with the root CA a \`CELLO_URL\` board's certificate must chain to, when the file pins none for it. Unset, only the roots added on this Mac, never a public CA. |
| \`CELLO_DATA_DIR\` | \`cello start\`'s data folder, \`~/.cello\` by default. |
| \`CELLO_WEB_DIR\` | A built web app for \`cello start\` to serve instead of its own. It serves every file in that folder, so point it only at a build. |
| \`CELLO_BUILD_COMMIT\` | The commit a build records when it's made outside a git checkout. |
| \`CELLO_HOST\` | The address \`cello start\` listens on, \`127.0.0.1\` by default. Any address other machines can reach needs a token. |
| \`CELLO_ALLOWED_HOSTS\` | Host names a proxy serves the board under, comma-separated, like \`cello.box\`. Each is accepted as \`cello.box\` or \`cello.box:443\`, from pages at exactly \`https://cello.box\`. Needs a token. |
| \`CELLO_SERVER_TOKEN\`, \`CELLO_SERVER_TOKEN_FILE\` | For \`cello start\`: the token every request must carry, or a file holding it. At least 64 characters, not one character repeated; make one with \`openssl rand -hex 32\`. Unset, the board needs no token, as on the Mac. |

Change the board only through \`cello\`. Never open, copy or edit \`~/.cello\` directly.

\`cello chat serve\` is hidden from help and this reference on purpose: it is the desktop app's chat process, which reads commands on stdin and needs \`CELLO_CHAT_DIR\`. Only the app runs it; agents never do.

## When something fails

Every error is one sentence that says what to do next. The usual ones:

| The message says | What it means | What to do |
| --- | --- | --- |
| Cello isn't running on 127.0.0.1:4747 | The server is down. | \`cello service status\` says why. Start the app or \`cello start\`. |
| This board (…) was opened by a newer Cello | The data folder was migrated by a newer Cello. Nothing was changed. | Update Cello, or point it at another board. Never edit the database. |
| Can't reach the board at https://cello.box | The remote board is down, off the tailnet, refused the token, or failed TLS. The reason is in brackets. | \`cello remote status\`. Nothing was queued; run it again once the box is up. |
| The box runs 0.7.0, this cello is 0.8.0 | The remote board is older than this CLI. Nothing was sent. | Update the box first; the message has the commands. |
| config.json must be mode 600 · config.json is not valid · config.json has no pinned certificate · Can't read …/config.json | The remote setting can't be used. | \`chmod 600\` it, or \`cello remote set\` again (or \`cello remote clear\`). |
| No certificate this Mac trusts signed https://cello.box's | \`cello remote set\` couldn't find a trusted root for the board's certificate. Nothing was saved. | Trust Caddy's root in the keychain, or pass it with \`--ca\`. |
| The board's certificate is signed by a public CA | \`cello remote set\` pins only a root added on this Mac. Nothing was saved. | Check you reached the box (on the tailnet). Pass \`--ca <file>\` only if you mean to pin that CA. |
| Cello on 127.0.0.1:4747 closed the connection before answering | The server restarted while your command ran. The change may have landed. | Check with \`cello task get\` before you run it again. |
| No task CEL-99 · No status named … · No label named … | A typo, it doesn't exist, or the human deleted that column. | The message lists the real names. |
| There's already a label named "board" | Label names are unique in a project, ignoring case. | Use that label; \`cello label list\` shows them all. |
| It was changed by … in the meantime | Someone changed the task while you acted. | Read it again, then rerun. |
| A reaction must be one emoji, like 👍 | \`cello task react\` got text or several emoji. | Pass one emoji. |
| No comment 01JD… on CEL-12 · CEL-12 has no comments yet | The id isn't on that task, or the task has no comments for \`last\`. | \`cello task get CEL-12\` shows each comment with its id. |
| This folder isn't in a git repository | The CLI can't find the project. | Pass \`--project KEY\`. |
| No project is linked to /path | The repo isn't a Cello project yet. | Run \`cello init\`, or pass \`--project KEY\`. |
| The key THAI is taken by ThaiLookup | \`cello init --key\` named a key another project has. | Pick another, or leave \`--key\` out. |
| --key builds won't do | The key is a word the app uses for its own pages (BUILDS, SETTINGS…). | Pick another key. |
| … is already used by Old Cello (archived) | An archived project holds this repo's folder. | Ask the human. |
| Several projects use this folder (A, B) | More than one project is linked to this repo. | Pass \`--project KEY\`. |
| Cello is already running for … (pid …), outside the service | \`cello service install\` found another server on the data folder. | Stop it, or \`cello service install --replace\`. |
| … is in a temp folder or a git worktree | \`cello service install\` from a build that can disappear. | Install with \`~/.local/bin/cello\`. |
| Cello is running for …, and restore only runs while it's stopped | \`cello restore\` refuses while a server runs. | Stop Cello, then run it again. |
| No backup 20261115-120000 in … | That backup id doesn't exist. | \`cello backup list\` shows the real ones. |
| The backup failed (…) · The restore of … failed while … | The disk is full or a file got in the way. The message says what changed. | Tell the human, with the message. |

## Command reference

<!-- cli-reference:start -->
Generated from the CLI's own \`--help\` by \`bun run docs:cli\`. Don't edit it by hand: change the command's descriptions in \`apps/cli/src/cli.ts\` and run that.

### cello context

Start here: the project, its columns (hidden ones too), labels and open milestones, the source your changes are credited to, and recent activity.

\`\`\`
cello context [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello init

Make the git repository you're in a Cello project: creates it with this repo's path (the main checkout's, from a worktree), named after the folder, with a free key made from the name, and prints its key and board URL. In a repo that's already a project it says which one and changes nothing.

\`\`\`
cello init [flags]
\`\`\`

| | |
| --- | --- |
| \`--name string\` | The project's name. Default: the repository's folder name. |
| \`--key string\` | Its task key: 2 to 10 letters or digits, starting with a letter (THAI gives THAI-1, THAI-2…). Default: one made from the name that no project has. |
| \`--workspace string\` | The workspace to put it in, by name. Default: the first one. |
| \`--json\` | Print JSON for scripts. |

### cello task list

Tasks in the current project: the columns of kind Not started and Active, unless --status picks another.

\`\`\`
cello task list [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |
| \`--status string\` | Only this status, by name (e.g. Backlog, Done). Without it: the columns of kind Not started and Active. |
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

Create a task in the current project (in Backlog unless --status says otherwise).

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
| \`--status string\` | Status by name, e.g. Todo. Default: the first Backlog column (ideas that still need discussing), else the first Not started one. |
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

React to a comment with an emoji: a quick answer that needs no words (👍 to a "go ahead"). Once per emoji; --remove takes it back.

\`\`\`
cello task react [flags] <key> <comment> <emoji>
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`comment string\` | The comment's id (\`cello task get\` shows it after each comment's author), or \`last\`: the newest comment on the task that you didn't write, else the newest. |
| \`emoji string\` | One emoji, e.g. 👍 ✅ 👀 ❤️ 🎉. |
| \`--remove\` | Take your reaction with that emoji back instead. |
| \`--json\` | Print JSON for scripts. |

### cello task archive

Archive tasks: they leave the board and lists, and \`cello task unarchive\` brings them back. Stops at the first that fails.

\`\`\`
cello task archive [flags] <keys...>
\`\`\`

| | |
| --- | --- |
| \`keys... string\` | Task keys, e.g. CEL-3 CEL-4. |
| \`--json\` | Print JSON for scripts. |

### cello task unarchive

Bring archived tasks back to the board, in the column they left from. Stops at the first that fails.

\`\`\`
cello task unarchive [flags] <keys...>
\`\`\`

| | |
| --- | --- |
| \`keys... string\` | Task keys, e.g. CEL-3 CEL-4. |
| \`--json\` | Print JSON for scripts. |

### cello comment edit

Replace the text of one of your comments on a task. Only your own: another's is refused.

\`\`\`
cello comment edit [flags] <key> <comment> [<text>]
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`comment string\` | The comment's id (\`cello task get\` shows it after each comment's author), or \`last\`: your newest comment on the task. |
| \`text string\` | The new text, in quotes; markdown renders on the card. (optional) |
| \`--body-file string\` | Read the new text from a file; - is stdin. |
| \`--json\` | Print JSON for scripts. |

### cello comment delete

Delete one of your comments on a task. Only your own: another's is refused.

\`\`\`
cello comment delete [flags] <key> <comment>
\`\`\`

| | |
| --- | --- |
| \`key string\` | A task key, e.g. CEL-3. |
| \`comment string\` | The comment's id (\`cello task get\` shows it after each comment's author), or \`last\`: your newest comment on the task. |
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

### cello column list

The board's columns in order: each one's kind, and which are hidden. Columns belong to the workspace, so its projects share them.

\`\`\`
cello column list [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello column create

Add a column to the board: Active unless --category says otherwise, last unless --before or --after places it.

\`\`\`
cello column create [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The column's name; any case. |
| \`--color string\` | A colour like "#3B82F6" (quoted, so the shell keeps the #). Default: one picked from the name. |
| \`--category string\` | Its kind: backlog, unstarted, started, completed, canceled. Done (completed) and canceled close a task; backlog and unstarted are not yet started. |
| \`--hidden\` | Hide it from the board (--no-hidden shows it); its tasks stay in it. |
| \`--before string\` | Put it right before (left of) this column. |
| \`--after string\` | Put it right after (right of) this column. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello column edit

Rename a column, recolour it, change its kind, hide or show it, or move it.

\`\`\`
cello column edit [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The column's name; any case. |
| \`--name string\` | A new name for the column. |
| \`--color string\` | A colour like "#3B82F6" (quoted, so the shell keeps the #). |
| \`--category string\` | Its kind: backlog, unstarted, started, completed, canceled. Done (completed) and canceled close a task; backlog and unstarted are not yet started. |
| \`--hidden\` | Hide it from the board (--no-hidden shows it); its tasks stay in it. |
| \`--before string\` | Put it right before (left of) this column. |
| \`--after string\` | Put it right after (right of) this column. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello column delete

Delete a column. One with tasks needs --move-to: its tasks (archived ones too) go to the end of that column first. The last column, and the last Done one, stay.

\`\`\`
cello column delete [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The column's name; any case. |
| \`--move-to string\` | The column its tasks go to, in every project on the board. Needed when it has tasks. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello project create

Make a project with no repository. To make the repository you're in a project, use \`cello init\`.

\`\`\`
cello project create [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The project's name. |
| \`--key string\` | Its task key: 2 to 10 letters or digits, starting with a letter. Default: one made from the name that no project has. |
| \`--color string\` | A colour like "#3B82F6" (quoted, so the shell keeps the #). |
| \`--description string\` | What the project is, in a line or two. |
| \`--workspace string\` | The workspace to put it in, by name. Default: the first one. |
| \`--json\` | Print JSON for scripts. |

### cello project edit

Rename the project, or change its colour or description.

\`\`\`
cello project edit [flags]
\`\`\`

| | |
| --- | --- |
| \`--name string\` | A new name for the project. Its key stays. |
| \`--color string\` | A colour like "#3B82F6" (quoted, so the shell keeps the #). |
| \`--description string\` | What the project is, in a line or two. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

### cello workspace create

Make a workspace: projects in it share their columns. A name another workspace has is refused.

\`\`\`
cello workspace create [flags] <name>
\`\`\`

| | |
| --- | --- |
| \`name string\` | The workspace's name. |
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

### cello doc history

A page's versions, newest first: each one's number, when, who and its title then. \`cello doc get --version\` reads one.

\`\`\`
cello doc history [flags] <slug>
\`\`\`

| | |
| --- | --- |
| \`slug string\` | The page's slug, e.g. billing-audit. |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--json\` | Print JSON for scripts. |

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

### cello activity

What happened in the project, newest first: tasks, comments, pages, milestones and columns, and who did it. One person's quick run of changes to a task is one row.

\`\`\`
cello activity [flags]
\`\`\`

| | |
| --- | --- |
| \`--project string\` | Project key, instead of the working folder's. |
| \`--limit integer\` | How many changes to read, 1 to 200. Default: 50. |
| \`--before integer\` | The next, older page: the number the last page's More: line gave. |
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

Search the project: task keys, titles and descriptions, comments, pages and docs, and project and label names. Each word matches the start of a word, stemmed (videos finds video), and all of them must match; a task key (CEL-15) prints that task, then everything that mentions it or is on it. Results come grouped by kind, best match first, with the matched words in [brackets]. The ⌘K bar in the app runs the same search.

\`\`\`
cello search [flags] <query...>
\`\`\`

| | |
| --- | --- |
| \`query... string\` | Words to find (each matches the start of a word, all of them required), or a task key like CEL-15. |
| \`--kind string\` | Only these kinds, comma-separated: task, comment, page (docs and specs too), project, label. |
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

### cello mcp

Serve Cello's MCP tools over stdio, for an agent that starts it: \`claude mcp add cello -- cello mcp\`. Same board, token and source as any command; a call without project uses the working folder's project. Runs until the client closes stdin.

\`\`\`
cello mcp [flags]
\`\`\`

### cello start

Run the Cello server on 127.0.0.1:4747 with data in ~/.cello (CELLO_PORT, CELLO_DATA_DIR), serving its built-in web app, or every file in CELLO_WEB_DIR when that folder has an index.html. To serve other machines (the box), set CELLO_HOST (the address to listen on), CELLO_ALLOWED_HOSTS (the names a proxy serves it under, like cello.box) and CELLO_SERVER_TOKEN or CELLO_SERVER_TOKEN_FILE (at least 64 characters); it refuses to listen beyond this machine without a token.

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

### cello remote set

Use the board on another machine (the box) for every command: reads the token from stdin, pins the root CA that signed an https board's certificate (one added on this Mac, never a public CA; or --ca), saves the address, token and root in ~/.config/cello/config.json (mode 600), then checks that the board answers. From then on the CLI trusts only that root for the board. CELLO_URL and CELLO_TOKEN override the file; CELLO_PORT or CELLO_DATA_DIR make a run ignore it, so dev servers and tests stay local.

\`\`\`
cello remote set [flags] <url>
\`\`\`

| | |
| --- | --- |
| \`url string\` | The board's address, e.g. https://cello.box. |
| \`--ca string\` | A PEM file holding exactly one self-signed root CA to pin, instead of the root added on this Mac that signed the board's certificate; a public CA's root is taken too, since you named it. |

### cello remote clear

Forget the remote board: deletes ~/.config/cello/config.json, so commands use this Mac's server again.

\`\`\`
cello remote clear [flags]
\`\`\`

### cello remote status

Show which board commands use, where that setting comes from, the root CA pinned for it (subject and SHA-256 fingerprint), the board's version and this cello's.

\`\`\`
cello remote status [flags]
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
