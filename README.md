<p align="center">
  <img src="docs/readme/banner.svg" alt="Cello: your agents, in harmony. A local task board for you and your AI coding agents." width="100%">
</p>

<p align="center">
  <b>A local task board for one developer and the coding agents they run.</b><br>
  Agents use it through a small CLI, and every change shows up on your board as it happens.
</p>

> [!WARNING]
> **Cello is experimental and changes fast.** One developer builds it in the open for his own daily work. Expect rough edges and breaking changes. It runs on macOS. Try it and open issues, but don't trust it with anything you can't lose yet.

## Why

Trackers like GitHub Issues and Linear are built for teams. Every change is a network round trip, agents reach them through slow, token-heavy tools, and the page doesn't move while you watch. When you work alone with a few coding agents, you want a board that runs on your Mac, answers in milliseconds, and that an agent can use from its shell without setup.

Cello is that board. It doesn't run, wake or manage agents; other tools do that. It keeps the tasks, and it records which tool made each change.

## How it works

One process on your Mac serves the board and owns one SQLite file in `~/.cello`. The board in the browser, the desktop app and the `cello` CLI all talk to it, and every change reaches every open board live.

Agents use the same CLI you do, from their own shell:

```bash
cello context                              # the project, its columns, labels, milestones and recent activity
cello task create "Checkout: show the delivery date" --label feature
cello task move SHOP-8 "In Progress"
cello task comment SHOP-8 "The date comes from the carrier's API." --attach checkout.png
cello doc publish report.md --task SHOP-8  # a page with screenshots and videos, linked to the task
```

Each change records its source: "You" for a change on the board, or the tool that ran the CLI ("Claude Code · T3 Code", "Codex", "CLI"). The board shows a cursor for each source as its changes land.

## What's in the box

| | |
| --- | --- |
| **Board and list** | Kanban and list layouts, filters by label, priority and milestone, and ⌘K search across tasks, comments, pages, projects and labels. Workspaces group projects; each project has its own key (`SHOP-12`). |
| **Tasks** | Markdown descriptions, priorities, labels, subtasks, milestones with progress, comments with screenshots, emoji reactions, and a history of every change with its source. |
| **Related tasks** | `cello related` and the task panel follow the links between tasks and pages: subtasks, pages published for a task, and task keys written in text. |
| **Pages** | Reports, docs and specs published as markdown, with images, video, diffs and Mermaid diagrams, versioned and read in a side panel next to the board. |
| **Desktop app** | An Electron app with a side panel for pages and `cello://` links. |
| **Backups** | Daily backups of the database and attached files, plus `cello backup` and `cello restore`. |

## Try it

You need macOS, [Bun](https://bun.sh) 1.4.4 and git.

```bash
git clone https://github.com/lnmunhoz/cello.git && cd cello
bun install

# Build the cello binary (the web app is embedded in it) and put it on your PATH
bun run --filter @cello/cli build
ln -sf "$PWD/apps/cli/dist/cello" ~/.local/bin/cello

# Start the server and open the board
cello start                 # http://127.0.0.1:4747, data in ~/.cello
```

Then, in each repository you want to track:

```bash
cello init                  # makes the repo a Cello project
```

To have your agents use it, add a line to the repo's `AGENTS.md` in your own words, such as "Track work in Cello, project SHOP: run `cello guide` once, then `cello context`." `cello guide` prints the CLI reference, [docs/cli.md](docs/cli.md). [docs/agent-setup.md](docs/agent-setup.md) walks an agent through the whole install.

## Roadmap

Cello's own backlog lives on a Cello board, and priorities move every week. In progress: custom columns per workspace (CEL-234). Next: commits on their tasks, read from git history (CEL-115), and the project Activity tab.

## Repository layout

| Path | What's there |
| --- | --- |
| `apps/server` | The Cello server: Bun, [Effect](https://effect.website), SQLite, RPC over HTTP and a WebSocket |
| `apps/web` | The board: React, built into the `cello` binary |
| `apps/cli` | The `cello` CLI, which also runs the server (`cello start`) |
| `apps/desktop` | The Electron desktop app |
| `packages/contract` | The RPC contract and tagged errors shared by every entry point |
| `packages/client` | The typed client |
| `packages/domain`, `packages/text`, `packages/release`, `packages/host` | Shared code by job: the board's rules, markdown and text helpers, builds and releases, Node and macOS code |
| `e2e` | End-to-end tests (Playwright), run in Docker with videos |
| `docs` | The CLI guide, testing and release notes, and decisions in `docs/internals` |
| [`SPEC.md`](SPEC.md) | The original design: problem, data model, architecture |

Developing on Cello itself: `bun run dev` starts a server on port 4748 with its data in `./.cello` (never your real board), and `bun run test`, `bun run typecheck` and `bun run test:e2e` run the suites. [AGENTS.md](AGENTS.md) holds the working rules the agents follow.

## Status and contributing

Cello is a personal tool going public early. The code, the CLI's flags and the data format will keep changing. Issues and ideas are very welcome; for anything bigger than a small fix, open an issue first so we can talk about it.

## License

[MIT](LICENSE)

---

<p align="center"><sub>Made with agents.</sub></p>
