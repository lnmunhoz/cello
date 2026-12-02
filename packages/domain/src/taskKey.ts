/** A project key, unanchored, for building patterns that find one inside text ("Create 2 tasks in CEL"). */
export const PROJECT_KEY_PATTERN = "[A-Z][A-Z0-9]{1,9}"
export const PROJECT_KEY = new RegExp(`^${PROJECT_KEY_PATTERN}$`)
export const TASK_KEY = new RegExp(`^(${PROJECT_KEY_PATTERN})-([1-9][0-9]*)$`)

export const isValidProjectKey = (key: string): boolean => PROJECT_KEY.test(key)

/**
 * Words the board uses at the top of its address space, which a project key would collide with: a
 * project's pages are `/<KEY>/…`, and the router matches without case, so a project keyed BUILDS would be
 * hidden behind the Builds page. The board's top-level routes (apps/web/src/app/router.tsx) and the
 * server's own paths. Add a word here with every new top-level route.
 */
const RESERVED_KEYS: ReadonlyMap<string, string> = new Map([
  ["BUILDS", "Builds page"],
  ["RELEASES", "Releases page"],
  ["SETTINGS", "Settings page"],
  ["REVIEW", "Review page"],
  ["AGENTS", "Agents page"],
  ["CHAT", "Chat page"],
  ["ASSETS", "app files"],
  ["ICONS", "app icons"],
  ["ATTACHMENTS", "evidence files"],
  ["RPC", "server connection"],
])

/** Why `key` can't be a project key ("can't be BUILDS, the address of…"), when a page of Cello's has that address; null when it can. */
export const reservedKeyProblem = (key: string): string | null => {
  const upper = key.toUpperCase()
  const what = RESERVED_KEYS.get(upper)
  return what === undefined ? null : `can't be ${upper}, the address of Cello's ${what} (/${upper.toLowerCase()})`
}

/** First letters of each word for multi-word names, else the first four letters (min 3). */
export const suggestProjectKey = (name: string): string => {
  const words = name.toUpperCase().replaceAll(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean)
  let key = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "").slice(0, name.length > 5 ? 4 : 3)
  key = key.replace(/^[0-9]+/, "")
  if (key.length < 2) key = (key + "PRJ").slice(0, 3)
  return key.slice(0, 10)
}

/**
 * The key a new project named `name` gets when none is given: the suggestion if no project has it,
 * else a longer start of the name (CEL → CELL → CELLO), else the suggestion with a number (CEL2, CEL3…).
 */
export const freeProjectKey = (name: string, taken: (key: string) => boolean): string => {
  const base = suggestProjectKey(name)
  const letters = name.toUpperCase().replaceAll(/[^A-Z0-9]/g, "").replace(/^[0-9]+/, "")
  const longer = [...Array(11).keys()].flatMap((n) => (n > base.length ? [letters.slice(0, n)] : []))
  const usable = (key: string) => !taken(key) && reservedKeyProblem(key) === null
  const free = [base, ...longer].find((key) => isValidProjectKey(key) && usable(key))
  if (free) return free
  for (let n = 2; ; n++) {
    const key = `${base.slice(0, 10 - String(n).length)}${n}`
    if (usable(key)) return key
  }
}

export const formatTaskKey = (projectKey: string, number: number): string => `${projectKey}-${number}`

export const parseTaskKey = (key: string): { projectKey: string; number: number } | null => {
  const match = TASK_KEY.exec(key.trim().toUpperCase())
  if (!match) return null
  return { projectKey: match[1]!, number: Number(match[2]) }
}

const BARE_NUMBER = /^#?([1-9][0-9]*)$/
const SPACED_KEY = /^([A-Za-z][A-Za-z0-9]{1,9})\s+#?([1-9][0-9]*)$/

/**
 * The task a search names (⌘K, CEL-162): `CEL-147` or `cel 147` (a project key, then the number),
 * or a bare `147` / `#147` (a number, in no project yet: projectKey null). The space form needs
 * a key in `projectKeys`, so "video 2" stays a word search. Null when the query is only words.
 */
export const parseTaskQuery = (query: string, projectKeys: ReadonlyArray<string>): { projectKey: string | null; number: number } | null => {
  const text = query.trim()
  const bare = BARE_NUMBER.exec(text)
  if (bare) return { projectKey: null, number: Number(bare[1]) }
  const spaced = SPACED_KEY.exec(text)
  if (spaced) {
    const projectKey = spaced[1]!.toUpperCase()
    return projectKeys.includes(projectKey) ? { projectKey, number: Number(spaced[2]) } : null
  }
  return parseTaskKey(text)
}

/**
 * The task keys a piece of text mentions ("building CEL-55, after CEL-35"), each once, in the order
 * they first appear. Only upper-case keys on word edges count, so "cel-55" or "XCEL-055x" don't.
 */
export const taskKeysIn = (text: string): string[] => {
  const keys = [...text.matchAll(new RegExp(`(?<![A-Za-z0-9_-])(${PROJECT_KEY_PATTERN})-([1-9][0-9]*)(?![A-Za-z0-9_])`, "g"))].map((m) => formatTaskKey(m[1]!, Number(m[2])))
  return [...new Set(keys)]
}

/** Where the board shows a task: `/CEL/3`. */
export const taskPath = (projectKey: string, number: number): string => `/${projectKey}/${number}`

/** The task a board path shows (`/CEL/3`, `/cel/3`), or null for any other path. */
export const parseTaskPath = (pathname: string): { projectKey: string; number: number } | null => {
  const match = /^\/([^/]+)\/([^/]+)$/.exec(pathname)
  return match ? parseTaskKey(`${match[1]}-${match[2]}`) : null
}

/**
 * The task a path shows docked beside a tab: on the board (`/CEL/3`), the Activity tab (`/CEL/activity/3`)
 * or a milestone's page (`/CEL/milestones/<id>/3`); null for any other path.
 */
export const dockedTaskPath = (pathname: string): { projectKey: string; number: number } | null => {
  const match = /^\/([^/]+)\/(?:activity\/|milestones\/[^/]+\/)([^/]+)$/.exec(pathname)
  return match ? parseTaskKey(`${match[1]}-${match[2]}`) : parseTaskPath(pathname)
}
