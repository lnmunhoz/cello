---
title: Testing Cello
summary: How Cello is tested. The three test layers, the no-sleeps rule and its one exception, which e2e specs to run for a change, and how the Docker runs work (where videos land, labels, CPU and memory caps).
---

# Testing Cello

AGENTS.md has the short version. This page holds the detail.

## Three layers

Each behavior is tested once, at the lowest layer that can fail:

- **Unit tests** sit next to the code (`FooService.test.ts` beside `FooService.ts`).
- **Integration tests** live in `<package>/test/integration/`: real pieces working together in one process.
- **End-to-end tests** live in `e2e/`: the built app in a real browser, recorded on video.

## No sleeps, timeouts, retries or polling

Await the event, drain the worker, or advance the test clock.

**One exception (the human, Nov 17, CEL-121):** a test whose point is launching a real OS process may take `UNDER_LOAD`, a 30 s limit defined in `apps/cli/test/integration/underLoad.ts` (`cli.ts` re-exports it). Examples: the CLI as Claude Code runs it, or a real `cello start`. Add a comment giving the test's measured time idle and under load. Anything else that's slow under load gets less work instead: a shared server or repo per file, smaller tests, calls in process.

## Pick the e2e specs

Don't run the full e2e suite every time (the human, Nov 16: the full run adds up as the project grows). Unit, integration, typecheck, lint and Effect's diagnostics (`bun run check:effect`) always run in full. For e2e, run only the specs that cover what changed:

- **Name them:** `bun run test:e2e -- e2e/taskpanel.spec.ts e2e/pagepanel.spec.ts` for web, `bun run test:docker:desktop -- <spec>` for desktop (only when the desktop app changed).
- **Pick them by what the change touches:** the spec for the screen or flow you changed, plus specs for screens that share the component (`grep -l` the component, route or test id in `e2e/`).
- **No UI effect, no e2e:** a server-only, CLI-only or docs change runs none, unless an e2e spec exercises that path.
- **Report them:** name the specs you ran, and why those, in the task's comment or page.

The **full e2e suite** (`bun run test:docker`, or `bun run test:e2e` with no spec) runs only in these cases:

- the change touches what every screen shares: the app shell, routing, `e2e/fixtures.ts` or other e2e helpers, the Docker test setup, the Playwright or Vite config, or a dependency
- before a minor or major release, or a packaged build (releases happen only when the human says; not before each merge)
- when the human asks

## UI runs in Docker, never on the human's screen

`bun run test:e2e` (web) and `bun run test:docker:desktop` (the Electron app, under Xvfb) run in a throwaway Linux container, so nothing opens a window on their Mac while they work.

- **Never run the desktop app, its e2e tests or the packaged app on the Mac.** `apps/desktop/playwright.config.ts` refuses to run there.
- `CELLO_ALLOW_LOCAL_DESKTOP=1` is only for a check that needs macOS itself (the Dock, `cello://` through LaunchServices, the app menu), and only when they ask for one.
- **The one exception is `bun run try`** (`scripts/try.ts`): it opens a worktree's build for the human to click through, when a feature is done or they ask to try a branch. It builds the CLI, starts a server on the first free port from 4748 with `<worktree>/.cello` (or joins the one already holding that folder), adds a Demo project, and opens the app beside the installed one, with its own user data in `<worktree>/.cello/desktop`, so two worktrees' apps run side by side. Closing the app stops the server it started; the server's output is in `<worktree>/.cello/logs/try-server.log`. It refuses `~/.cello` and port 4747. It never counts as a test.

## How the Docker runs work

- **What they need:** the runs (`scripts/test-in-docker.ts`) need OrbStack running.
- **What they test:** the worktree they're run from. It's mounted read-only and copied into the container, which installs with a cached Bun store. The container has its own network, so the tests' default ports never meet the Mac's.
- **Where results land:** each run gets `test-results/docker/<time>-<label>-<pid>/`, and `test-results/docker/latest` points at the newest. Videos, screenshots, logs and `summary.txt` are there (`web/videos`, `desktop/videos`, `desktop/screenshots`). Look at them, and attach them as evidence.
- **Runs at once and cleanup:** two runs at once don't clash. The last five of each mode (or of each `CELLO_TEST_LABEL`) are kept.
- **Environment passed in:** `CELLO_E2E_REVIEW=1` records slow videos (each step held; see [evidence-videos.md](evidence-videos.md)). `CELLO_E2E_SLOWMO` is passed in too.
- **Coverage:** the `unit` step runs `bun run test:coverage` (Vitest with Istanbul, which works under `bun --bun`), so every full run leaves a coverage report of the unit and integration tests in `coverage/` of the run folder: open `coverage/index.html`, and `coverage/coverage-summary.json` has the totals. On the Mac, `bun run test:coverage` writes the same to `./coverage` (ignored by git). E2e tests aren't counted.
- **Caps:** 4 CPUs and 6 GB by default. `TEST_CPUS` and `TEST_MEMORY` change them.
- **On another machine:** set `CELLO_TEST_DOCKER_HOST=ssh://[user@]host[:port]` to run the container on that machine's Docker instead of the local one, for example a build box that keeps the laptop's CPU free. The runner copies the files git would track (tracked and untracked, never ignored ones such as `.env` or `node_modules`) to `~/.cello-test/<run>/` there, runs the container, brings the results back into the usual run folder, and removes the copy. The machine needs Docker, ssh access for your user, and `tar`.
- **The self-hosting image** (`docker/server.Dockerfile`) has its own smoke test, `bun run test:docker:server`: it builds the image for this machine, starts it with a token and a temp data folder, waits for the banner, checks `/rpc` answers 401 without the token, and removes the container. `bun run test` skips it. Run it when the Dockerfile, `.dockerignore`, the compose example or `cello start`'s settings change.
- **The image** (`docker/test.Dockerfile`: Playwright's image for the pinned `@playwright/test`, plus Bun and ffmpeg) builds on the first run. It rebuilds only when the Dockerfile or those versions change.
