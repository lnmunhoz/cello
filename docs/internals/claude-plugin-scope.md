# The Claude plugin: installed once, configured per project (CEL-214)

Decisions from CEL-214 (Nov 20). Lucas: "that is gonna cause a lot of drift everytime I update cello skills", "The plugin could be installed globally but the configuration is per project", "work on that so we avoid this drift, its troubling the workflow right now". He had 0.4.17's plugin installed while running 0.8.0.

## What is global, what is per project

- **Global, once per machine:** `~/.claude/settings.json` holds the plugin (`extraKnownMarketplaces.cello`, `cello@cello: true`), every Cello hook and `Bash(cello:*)`. `cello install claude` writes it; `--user` says the same.
- **Per project, only:** being a Cello project (`cello init`), its `LIFECYCLE.md`, its own agents, its AGENTS.md section. Nothing of Cello's goes into a project's settings any more.
- **`--local` stays** (Cello in this project only: `.claude/settings.local.json`), and is refused once the user's file has Cello's hooks, since they would run twice. `--shared` is unchanged.

## The project check, in front of every hook

- **Why:** a global hook runs in every repo Claude Code opens. Before this, none was silent outside a project: the comment hooks and test-run hooks sent session headers, and the server registers a session and an actor for any request that carries one (`SessionService`); the artifact guard denied every publish; SubagentStart printed its context anywhere.
- **What it does:** `cello hook claude <event>` reads stdin once, finds the main checkout of the input's folder, and asks the board whether it is a project (`whoami`, **without a session header**: the server resolves that to the human and records nothing). No git repo, no project, no server, no answer in time: print nothing, exit 0.
- **The cache:** one 0o600 file per server port and repo, in `$TMPDIR/cello-projects`: a project is remembered for an hour, "not a project" for a minute (so `cello init` counts within a minute), a failed call never. A stamp in the future (a clock set back) isn't trusted. It shares its helper with the claim cache.
- **A changed guarantee:** in a project with the server down and no answer remembered in the last hour, the artifact guard and SubagentStart's context say nothing. They fail open like the other guards. Before, the artifact guard needed no server at all.
- **Cost:** about 100 ms per hook run in every repo (measured on this Mac: 81 ms for the process start, 107 ms for a Stop hook in a repo that is no project, answer cached: finding the repo and one small file read). Lucas accepted it; the matchers are not narrowed, so comment delivery after any tool still works.

## Keeping the plugin folder current

- **Trigger:** every command of a compiled `cello`, before it runs (`run()`), brings an installed plugin folder up to date with the files built into the binary. It's a check of about 8 small files in a process that costs about 80 ms anyway (measured: `cello --version` takes 81 ms with the folder installed and with nothing to check alike).
- **Why this trigger:** a release's deploy ends with `cello service restart`, run by the new binary, so the folder is current the moment a release goes live, before any new Claude session reads it. A binary replaced any other way heals on its first command or hook. A SessionStart hook would run after the session had already loaded the plugin.
- **Rules:**
  - Only a folder `cello install claude` wrote (it holds `.cello-files.json`). Never creates one.
  - Never downgrades: the folder's plugin version newer than the binary's is left alone (an old `cello` still on the PATH).
  - Only a strictly older version is rewritten, or a file of the binary's manifest that is missing. The same version with different text is left alone: `compiled` is set for every build, a worktree's included, so a dev build with unreleased plugin text and the release (one version) would otherwise take turns rewriting it. `cello install claude` is what puts a same-version build's text in.
  - **The version stamp lands last:** `writePluginFolder` writes `plugin.json` after every other file and the removals, and `.cello-files.json` after it. A refresh that fails or is killed half way leaves the old version stamped, so the next one (an older version) heals the folder instead of taking it for current.
  - Never touches a settings file, never prints, never fails a command; any error (inside the data folder, a symlinked subfolder, a read-only folder, two commands racing on the stale-file cleanup) leaves the folder as it was.
  - **Never from source:** `CliBuild.compiled` is set only by `apps/cli/scripts/build.ts`. Tests, `bun apps/cli/src/bin.ts` and a worktree's dev runs never write the plugin folder.

## Moving out of the old per-project copies

- **`cello install claude` migrates.** After the plugin folder and the user's file are written, it takes Cello's entries out of this repo's `.claude/settings.local.json` and every board project's, in every workspace (`snapshot.get` is one workspace's board, so each workspace is asked for its own; there is no lighter project-list call). The order means Cello is never off everywhere.
- **Only Cello's entries:** its hooks (`cello hook claude …`); its `cello` marketplace when it is exactly Cello's folder; `cello@cello` only when `true` (a `false` is the user turning Cello off in that repo, and stays), and not when the file declares someone else's `cello` marketplace; `Bash(cello:*)` only when the user's file allows it. When the user's file says `cello@cello: false`, the project's plugin entries stay too (the sweep would otherwise turn the plugin off where a project had it on); only the hooks and the rule go. Other hooks, other settings, key order and the committed `.claude/settings.json` are never touched. A repo that isn't a project on the board isn't looked at.
- **The user's file** is written through `writeFileAtomically` with its first pristine `.bak` kept (later copies go to `.bak.1`): it is often chezmoi's and holds the user's own settings.
- **The other projects' files keep their backup outside the repo**, in `<share>/cello/settings-backups/<repo name>-<hash>/settings.local.json.<UTC time>` (a sibling of the plugin folder, never inside `~/.cello`; 0600 in a 0700 folder; never over an earlier copy; its path is printed in the file's line). A local settings file can hold env values or tokens, and a `.bak` beside it is untracked in the repo, one `git add -A` from a commit. The copy is made first; if it can't be, the file is left alone, and if the write then fails the copy is removed. Writes keep symlinks (dotfiles keep working). One file that can't be read or written is skipped with a line; the install still succeeds. With the server down only this repo's file is tidied, and it says so.
- **Do it after the release is live.** An old `cello` on the PATH running the new global hooks wouldn't have the project check.

## `--shared` and the user's file together

Claude Code's hooks documentation (https://code.claude.com/docs/en/hooks, checked 2026-11-20) says: "If you define the same handler in more than one settings file, it runs once. A plugin's or skill's copy of the same handler stays separate." Cello's hook entries are identical in every file (same command, matcher and timeout), so a `--shared` install next to the user's does not run anything twice. The page doesn't define "the same handler" beyond that; the commands are byte-identical, so no special handling is needed.

## `cello context` and the AGENTS.md section

`cello context` says in one line when the repo's "Tracking work in Cello" section is older than this cello's (`withAgentsSection` would update or replace it). It only reads. No section, a customised one, one that isn't Cello's, markers that don't pair, or `--project` from another folder: no line. `--json` is unchanged. Shrinking the section to a pointer at the plugin skill is a follow-up (CEL-222); moving the generic agents into the plugin another (CEL-223).

## Dotfiles

`~/.claude/settings.json` is managed by chezmoi. After `cello install claude`, `chezmoi add ~/.claude/settings.json` and push, or a `chezmoi apply` undoes it. A Mac without `cello` would show a hook error for every hook; accepted (one Mac today), no `command -v` guard.
