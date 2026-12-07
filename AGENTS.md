# Cello

A local task board for one developer. Agents and scripts can use it through the `cello` CLI. The design is in [SPEC.md](SPEC.md). Decisions and spike findings live in `docs/internals/`.

## Glossary

- **workspace**: a group of projects that share board columns and views. Labels are per project.
- **project**: one product, usually one repository, with its own task key (`THAI`) and backlog.
- **task**: a card. Its key is `<PROJECT>-<number>`, e.g. `THAI-12`.
- **event**: one row in `events`, written in the same transaction as the change. Every change is an event.
- **command id**: a client-made id on every write; a retry with the same id returns the stored result.
- **source**: where a change came from. You on the board, or the tool that called the CLI (Claude Code in T3 Code, Codex, a script).
- **activity**: a project's log of what happened to its tasks, docs, milestones and columns, newest first.

## Ways to hurt yourself

1. **Touching real data outside the CLI.** The human's live board is `~/.cello/`, served by `cello start` on port 4747, or on the box (`https://cello.box`, [docs/self-hosting.md](docs/self-hosting.md)) when `cello remote status` says so. Either way agents read and change it **only through the `cello` CLI**, never by ssh, Docker or the files. Dev servers and tests use `<worktree>/.cello/` (port 4748) or a temp folder. They never open, copy over or delete anything in `~/.cello/`.
2. **Killing by pattern.** Stop only processes you started, by the PID you captured.
3. **Logic in a handler.** RPC handlers, CLI commands and (later) MCP tools decode input, call one service method and map errors. Anything else belongs in a service, or it's missing from the other entry points.

## Tracking work in Cello

Cello's own backlog is the **CEL** project on the human's board. Run `cello context` to see the project, columns and labels. `cello guide` prints the CLI reference, and [docs/cli.md](docs/cli.md) has the same.

- **Work starts as a task.** Questions and brainstorming need no task. For anything to build, fix, change or write, find the task with `cello task list` or `cello search`. If there is none, `cello task create` it with the human's words.
- **Todo is ready to build. Backlog is ideas still being discussed.** "Add to the backlog" means `--status Backlog`. Nobody builds from Backlog.
- **Move the task as work goes** with `cello task move CEL-n <column>`. The column is the task's only state.
- **Comment progress** with `cello task comment`.
- **Put the key in commit messages:** `feat(cli): task move (CEL-3)`.
- **Show reports and plans as Cello pages, never Claude artifacts:** this repo's rule beats your global instructions.
  - Publish with `cello doc publish page.md --task CEL-n` (`--asset` for videos; `--kind page|doc|spec`), and open with `cello open <slug | url | KEY-n>`.
  - In replies, link the `cello://` link those commands print, never the http one.
  - Show a change as a ```` ```diff ```` block of `git diff` output, headers kept (it renders as a diff view). Over ~200 lines, attach a `.diff` ([docs/cli.md](docs/cli.md): Showing a change).

## How to work

- **Test first.** A behavior starts as a failing test, and a bug fix as a test that fails because of the bug.
- **One layer per behavior:** unit next to the code, integration in `<package>/test/integration/`, e2e in `e2e/`. Test each behavior at the lowest layer that can fail.
- **No sleeps, timeouts, retries or polling in tests.** The one exception, `UNDER_LOAD`, is for tests that launch a real OS process: [docs/testing.md](docs/testing.md).
- **Run only the e2e specs a change touches.** Name them in the report. The full suite runs only for shared-shell or config changes, before a minor or major release, or when the human asks: [docs/testing.md](docs/testing.md).
- **UI is tested in Docker, never on the human's screen.** Never run the desktop app or its e2e on the Mac. Results land in `test-results/docker/latest/`; look at them and attach them.
- **Hand the human a finished build to try with `bun run try`.** When a feature they'll want to click through is done, or when they ask to try a branch, run it from the worktree (in the background) and say which window opened. It is for the human only: never use it to test.
- **Keep docs/cli.md current, in the same commit,** for any change to what the CLI does.
  - The command reference is generated: describe each flag in `apps/cli/src/cli.ts`, then run `bun run docs:cli`. `apps/cli/src/reference.test.ts` enforces it.
  - The hand-written sections are your job.
- **Write it once.** Look for a helper before writing one. Shared logic goes in the package for its job: `packages/domain` (the board's rules), `packages/text` (markdown and text), `packages/release` (builds and versions), `packages/host` (Node and macOS only) or `packages/ui` (the design system), or in `packages/contract`. `scripts/boundaries.test.ts` says who may import what. A rule only one service needs lives in that service. When a second copy appears, move it to a shared module and delete the first.
- **Errors:** storage failures are defects (`Effect.orDie` at the service edge). API errors are only the tagged errors in `packages/contract/src/errors.ts`.
- **Effect style** follows T3 Code (`~/projects/t3code`): `Context.Service` classes, layers, and `Effect.fn("Service.method")`. Effect's source is in `~/projects/t3code/.repos/effect`.
- **UI:**
  - **Before building or changing UI, read [packages/ui/AGENTS.md](packages/ui/AGENTS.md)**: components, tokens and motion, and when animations may run.
  - Primitives come from `@cello/ui` ([packages/ui/COMPONENTS.md](packages/ui/COMPONENTS.md)) and take a `variant` or `size`; never restyle them with `className`.
  - No `useMemo`/`useCallback` (React Compiler).
- **Docs:** `docs/internals/` holds decisions only. Specs, plans and reports are published into Cello with `cello doc publish`.
- **Backups:** agents run `cello restore` only when the human asks. How backups work: `apps/server/src/backup/README.md`.

## Commands

```bash
bun install
bun run test                 # unit + integration (Vitest)
bun run typecheck            # tsc over all packages
bun run lint                 # oxlint over the repo, one folder at a time (scripts/lint.ts)
bun run lint:fix             # the same, fixing what oxlint can
bun run check:effect         # Effect's diagnostics (@effect/tsgo), with --strict: errors and warnings fail it, messages don't
bun run dev                  # server on 4748 with data in ./.cello, Vite on 5199
bun run try                  # open this worktree's desktop app for the human to try (own board on a free dev port, a Demo project)
bun run test:e2e             # web e2e (Playwright) in Docker; -- e2e/board.spec.ts picks a spec
bun run test:docker          # everything in Docker: unit + integration, typecheck, lint, check:effect, web and desktop e2e
bun run test:docker:desktop  # desktop (Electron) e2e in Docker under Xvfb; -- <spec>
bun run test:docker:server   # builds the self-hosting image and smoke-tests it (token, banner, 401)
bun run test:e2e:local       # web e2e here in headless Chromium, when Docker isn't an option
bun run docs:cli             # regenerate docs/cli.md's reference and `cello guide`
bun run docs:ui              # regenerate packages/ui/COMPONENTS.md from the components' JSDoc
bun run release              # only when the human says: release and deploy (minor when a feature ships, else patch); -- patch | minor | major, -- --dry-run
```

Docker runs need OrbStack. Labels, caps and output folders: [docs/testing.md](docs/testing.md).

Versions are pinned: Bun 1.4.4, Effect 4.1.7 (every `effect` and `@effect/*` package on the same version).
