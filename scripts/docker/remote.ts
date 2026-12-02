// Runs the test container on another Docker machine over ssh, when CELLO_TEST_DOCKER_HOST is set
// (e.g. `ssh://user@builder`). Docker itself already talks to a remote daemon through DOCKER_HOST;
// what doesn't travel is the two folders the container mounts, the worktree (/src) and the results
// (/out). So the worktree's files go to a folder on that machine first, the results come back after,
// and the folder is removed. Only the files git would track are sent (tracked and untracked, never
// ignored ones), so env files, node_modules and other local-only files stay on this machine.
import { spawnSync } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"

export type SshHost = { readonly target: string; readonly port: string | undefined }

/** `ssh://[user@]host[:port]` as ssh's target and port; undefined for anything else. */
export const parseSshHost = (url: string): SshHost | undefined => {
  const match = /^ssh:\/\/((?:[^@/:]+@)?[^@/:]+)(?::(\d+))?\/?$/.exec(url.trim())
  return match?.[1] ? { target: match[1], port: match[2] } : undefined
}

/** The arguments to run `command` on `host` with ssh. */
export const sshArgs = (host: SshHost, command: string): string[] => [
  ...(host.port ? ["-p", host.port] : []),
  host.target,
  command,
]

/** The worktree's files that exist on disk and git would track: tracked and untracked, never ignored. */
export const filesToSend = (repo: string): string[] => {
  const listed = spawnSync("git", ["-C", repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  }).stdout ?? ""
  return [...new Set(listed.split("\0").filter(Boolean))].filter((file) => fs.existsSync(path.join(repo, file)))
}

const ssh = (host: SshHost, command: string, input?: string | Buffer) =>
  spawnSync("ssh", sshArgs(host, command), { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })

/** How long one copy may take before it counts as stalled; a stalled copy is tried once more. */
export const COPY_TIMEOUT_MS = 10 * 60 * 1000

/** Where the container's two mounts are: the worktree's copy and the results folder. */
export type Mounts = { readonly src: string; readonly out: string }

/** Copies the worktree to `<home>/.cello-test/<run>/src` on the host; returns the src and out folders there. */
export const sendWorktree = (host: SshHost, repo: string, run: string): Mounts => {
  const home = ssh(host, "printf %s \"$HOME\"").stdout?.trim()
  if (!home) throw new Error(`couldn't reach ${host.target} over ssh`)
  const base = `${home}/.cello-test/${run}`
  const files = filesToSend(repo)
  // tar reads the file list from stdin (NUL-separated) and streams the archive into ssh.
  const copy = () => spawnSync(
    "sh",
    ["-c", `COPYFILE_DISABLE=1 tar -C ${quote(repo)} --null -T - -cf - | ssh ${sshArgs(host, `mkdir -p ${quote(base)}/src ${quote(base)}/out && tar --warning=no-unknown-keyword -xf - -C ${quote(base)}/src`).map(quote).join(" ")}`],
    { input: files.join("\0"), maxBuffer: 16 * 1024 * 1024, timeout: COPY_TIMEOUT_MS, killSignal: "SIGKILL" },
  )
  let pack = copy()
  if (pack.status !== 0) pack = copy()
  if (pack.status !== 0) throw new Error(`couldn't copy the worktree to ${host.target}: ${pack.stderr?.toString().trim()}`)
  return { src: `${base}/src`, out: `${base}/out` }
}

/** Brings the run's results back into `localOut`, then removes the run's folder on the host. */
export const fetchResults = (host: SshHost, remoteOut: string, localOut: string): boolean => {
  const run = path.dirname(remoteOut)
  const copy = () => spawnSync(
    "sh",
    ["-c", `ssh ${sshArgs(host, `tar -C ${quote(remoteOut)} -cf - .`).map(quote).join(" ")} | tar -xf - -C ${quote(localOut)}`],
    { maxBuffer: 16 * 1024 * 1024, timeout: COPY_TIMEOUT_MS, killSignal: "SIGKILL" },
  )
  const ok = copy().status === 0 || copy().status === 0
  ssh(host, `rm -rf ${quote(run)}`)
  return ok
}

const quote = (value: string) => `'${value.replaceAll("'", String.raw`'\''`)}'`
