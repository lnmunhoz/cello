// Runs Cello's tests in a throwaway Linux container (Docker, through OrbStack on Lucas's Mac), so UI
// tests never open a window on his screen: the desktop app's Electron runs under Xvfb in there. The
// worktree you run it from is mounted read-only and copied inside; results come back to
// test-results/docker/. Follows focus-extension's scripts/run-in-container.mjs.
//
//   bun run test:docker                      unit + integration, typecheck, lint, Effect's diagnostics, web e2e, desktop e2e
//   bun run test:docker:e2e [-- <args>]      web e2e only; args go to `playwright test`
//   bun run test:docker:desktop [-- <args>]  desktop e2e only
//
// Each run gets its own folder, test-results/docker/<time>-<label>-<pid>/ (scripts/docker/runFolders.ts),
// with summary.txt, logs/, web/videos (MP4), desktop/videos (MP4) and desktop/screenshots;
// test-results/docker/latest points at the newest. e2e-progress.json there says where the run is as it goes
// (stage, passed and failed of the total, each failure; CEL-134). The label is the mode, or CELLO_TEST_LABEL.
// TEST_CPUS and TEST_MEMORY change the 4 CPU and 6 GB caps. CELLO_TEST_DOCKER_HOST=ssh://[user@]host runs
// the container on that machine's Docker instead (scripts/docker/remote.ts). CELLO_E2E_SLOWMO and CELLO_E2E_ONLINE
// are passed in. The image (docker/test.Dockerfile) is built on the first run and again only when
// the Dockerfile or the pinned Playwright or Bun version changes.
import { spawn, spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { buildArgs, dockerArgs, imageTag, parseCommand, passedEnv, versions } from "./docker/container.ts"
import { lineSplitter } from "./docker/progress.ts"
import { fetchResults, parseSshHost, sendWorktree } from "./docker/remote.ts"
import { progressReporter, writeAtomically } from "./docker/reporter.ts"
import { finishRun, startRun } from "./docker/runFolders.ts"
import { duration, parseSteps, resultFolders, stopReason, summarize } from "./docker/summary.ts"

const repo = path.resolve(import.meta.dir, "..")

const docker = (args: ReadonlyArray<string>, inherit = false) =>
  spawnSync("docker", args, { stdio: inherit ? "inherit" : "ignore" }).status === 0

const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" }).stdout?.trim() ?? ""

/** Files with `ext` in `dir`, 0 when it's missing. */
const countFiles = (dir: string, ext: string) => {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(ext)).length
  } catch {
    return 0
  }
}

const read = (file: string) => {
  try {
    return fs.readFileSync(file, "utf8")
  } catch {
    return ""
  }
}

const parsed = parseCommand(process.argv.slice(2))
if ("error" in parsed) {
  console.error(parsed.error)
  process.exit(2)
}
const { mode, args } = parsed

// Another machine's Docker, when asked for: every docker command below goes there.
const remoteUrl = process.env.CELLO_TEST_DOCKER_HOST
const remote = remoteUrl ? parseSshHost(remoteUrl) : undefined
if (remoteUrl && !remote) {
  console.error(`CELLO_TEST_DOCKER_HOST must look like ssh://[user@]host[:port], not ${remoteUrl}`)
  process.exit(2)
}
if (remoteUrl) process.env.DOCKER_HOST = remoteUrl

if (remote && !docker(["info"])) {
  console.error(`Couldn't reach Docker on ${remote.target} over ssh (CELLO_TEST_DOCKER_HOST).`)
  process.exit(1)
}
if (!docker(["info"])) {
  console.error("Docker isn't running. Start OrbStack (`open -a OrbStack`, or Docker Desktop) and try again.")
  process.exit(1)
}

const pinned = versions(repo)
const dockerfile = path.join(repo, "docker/test.Dockerfile")
const image = imageTag({ dockerfile: fs.readFileSync(dockerfile, "utf8"), ...pinned })
if (!docker(["image", "inspect", image])) {
  console.log(`Building the test image ${image} (Playwright ${pinned.playwright}, Bun ${pinned.bun}); only when it changes…`)
  const buildStart = Date.now()
  if (!docker(buildArgs({ tag: image, dockerfile, ...pinned }), true)) {
    console.error(`Couldn't build ${image} from docker/test.Dockerfile.`)
    process.exit(1)
  }
  console.log(`Built ${image} in ${duration(Math.round((Date.now() - buildStart) / 1000))}.`)
}

const cpus = process.env.TEST_CPUS ?? "4"
const memory = process.env.TEST_MEMORY ?? "6g"
// A fresh folder per run: OrbStack can keep a deleted folder mounted, so a run never empties or replaces one.
const out = await startRun(path.join(repo, "test-results/docker"), process.env.CELLO_TEST_LABEL || mode)
const folder = path.relative(repo, out)
const started = new Date()
// On another machine the container mounts a copy of the worktree there, and its results come back after.
const mounts = remote ? sendWorktree(remote, repo, path.basename(out)) : { src: repo, out }
const where = remote ? ` on ${remote.target}` : ""
console.log(`Running ${[mode, ...args].join(" ")} in ${image}${where} (${cpus} CPUs, ${memory}); results in ${folder}/`)

// Ctrl+C (or a kill) stops the container by its name; this process stays to write the summary.
const name = `cello-test-${path.basename(out)}`
let signalled = false
const stop = () => {
  signalled = true
  spawnSync("docker", ["kill", name], { stdio: "ignore" })
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
// Where the run is, in e2e-progress.json (CEL-134).
const progress = progressReporter(out, { write: writeAtomically })
const status = await new Promise<number | null>((resolve) => {
  const child = spawn("docker", dockerArgs({ image, name, mode, args, repo: mounts.src, out: mounts.out, cpus, memory, env: process.env }), { stdio: ["inherit", "pipe", "pipe"] })
  // The output still goes where it always did; each line also moves the progress on.
  const follow = (from: NodeJS.ReadableStream | null, to: NodeJS.WriteStream) => {
    const split = lineSplitter()
    // Where it goes may close (`| head`): the run goes on, and so does its progress.
    to.on("error", () => {})
    from?.on("data", (chunk: Buffer) => {
      to.write(chunk)
      for (const line of split.push(chunk.toString("utf8"))) progress.line(line)
    })
    from?.on("end", () => split.end().forEach(progress.line))
  }
  follow(child.stdout, process.stdout)
  follow(child.stderr, process.stderr)
  child.once("error", () => resolve(null))
  child.once("close", (code) => resolve(code))
})
if (remote && !fetchResults(remote, mounts.out, out)) console.error(`Couldn't copy the results back from ${remote.target}.`)
progress.finish({ exit: status, signalled })

const steps = parseSteps(read(path.join(out, "steps.tsv")))
const summary = summarize({
  mode,
  args,
  started,
  seconds: Math.round((Date.now() - started.getTime()) / 1000),
  image,
  repo,
  commit: `${git("rev-parse", "--short", "HEAD")} on ${git("rev-parse", "--abbrev-ref", "HEAD")}${git("status", "--porcelain") ? " with uncommitted changes" : ""}`,
  limits: `${cpus} CPUs, ${memory} memory`,
  env: passedEnv(process.env),
  steps,
  logs: Object.fromEntries(steps.map((step) => [step.name, read(path.join(out, "logs", `${step.name}.log`))])),
  files: Object.fromEntries(resultFolders(mode).map(({ label, dir, ext }) => [label, countFiles(path.join(out, dir), ext)])),
  stop: stopReason({ signalled, exit: status }),
  exit: status,
})
fs.writeFileSync(path.join(out, "summary.txt"), summary)
await finishRun(out)
console.log(`\n${summary}\nResults: ${folder}/  (test-results/docker/latest is the newest run)`)
process.exit(status ?? 1)
