/**
 * `/settings?project=THAI` was where a project's labels and settings since removed (testing profile, waking, merge)
 * lived (CEL-80); they're on the project's own Settings tab now (CEL-164), and the old address
 * redirects there (app/router.tsx).
 */
import type { SearchParams } from "../lib/searchParams.ts"

export interface SettingsSearch {
  readonly project?: string
}

export const parseSettingsSearch = (search: SearchParams): SettingsSearch => {
  const project = search["project"]
  return typeof project === "string" && project.trim() !== "" ? { project: project.trim().toUpperCase() } : {}
}
