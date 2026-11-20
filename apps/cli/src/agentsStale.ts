// Whether a repo's "Tracking work in Cello" section is older than this cello's (CEL-214). `cello init
// --agents-md` (agentsMd.ts) writes the section and, run again, brings it up to date; this only looks, so
// `cello context`, the first command of a session, can say when that's due. Reads one file, writes nothing,
// and never fails: anything it can't judge (no file, no section, a section of the repo's own, markers that
// don't pair) is "not stale", since `cello init --agents-md` would leave those alone or refuse them anyway.
import * as fs from "node:fs"
import { agentsFile, agentsSection, withAgentsSection } from "./agentsMd.ts"

/** The file holding a section `cello init --agents-md` would update or replace, or null when there isn't one. */
export const staleAgentsSection = (checkoutRoot: string, doc: string, key: string): string | null => {
  try {
    const file = agentsFile(checkoutRoot)
    if (!fs.existsSync(file)) return null
    const { change } = withAgentsSection(fs.readFileSync(file, "utf8"), agentsSection(doc, key))
    return change === "updated" || change === "replaced" ? file : null
  } catch {
    return null
  }
}
