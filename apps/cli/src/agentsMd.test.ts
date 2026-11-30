// `cello init --agents-md`: the "Tracking work in Cello" section comes from docs/cli.md (through
// `cello guide`'s copy of it), so the command and the doc can't say different things.
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import {
  addAgentsSection,
  AGENTS_END,
  AGENTS_HEADING,
  AGENTS_START,
  agentsBlock,
  agentsFile,
  agentsSection,
  lineDiff,
  withAgentsSection,
} from "./agentsMd.ts"
import { PAST_SNIPPET_LINES } from "./agentsMdHistory.ts"
import { GUIDE } from "./guide.ts"

/** Real lines of an earlier snippet (8a8d6d6's era), for project THAI: what an untouched old section holds. */
const RUN_CONTEXT = "- Run `cello context` at the start of each session."
const OLD_CLAIM = "- Claim a task before working on it (`cello task claim THAI-n`), and put the key in commit messages (`fix(api): rate limit (THAI-12)`)."
const ANSWER = "- Answer Lucas on the card with `cello task comment`. His comments come to your session by themselves."
const OLD_SNIPPET = [
  AGENTS_HEADING,
  "",
  "This repo's tasks live in Cello, project **THAI** on Lucas's board. Agents use it only through the `cello` CLI.",
  "",
  RUN_CONTEXT,
  OLD_CLAIM,
  ANSWER,
].join("\n")

/** The section as `cello init --agents-md` wrote it just before CEL-98 (c8f1ba3), when it still named Lucas, for project KEY. */
const BEFORE_CEL_98 = [
  "## Tracking work in Cello",
  "",
  "This repo's tasks live in Cello, project **KEY** on Lucas's board. Agents use it only through the `cello` CLI.",
  "",
  "- Before your first `cello` command in a session, run `cello guide` once: it's the full reference (concepts, workflow, every command, what each error means). Don't guess.",
  "- **First decide: is Lucas asking you to do something, or just talking?** Questions, brainstorming and explanations are conversation: answer, no task. A request to do something (build, fix, change, write, set up) is work, and work starts as a Cello task **before you read code or plan**: check whether the task exists (`cello task list`, `cello task get KEY-n`); if not, `cello task create \"<title>\"` with his words quoted in the description; then `cello task claim KEY-n`, then do it. This covers small requests, follow-ups and anything he sends mid-task (each distinct request is its own task). When a chat turns into \"ok, do it\", that's the moment to create it. `cello install claude` enforces it: a hook refuses your edits in this repo until your session has claimed a task.",
  "- Run `cello context` at the start of each session.",
  "- Put the task key in commit messages (`fix(api): rate limit (KEY-12)`).",
  "- In Progress means someone is on it right now. When you wait on Lucas's decision, ask on the card with `cello task ask` (the task waits in Needs input). When you stop, put the state on the card and move it back to Todo.",
  "- Hand finished work to Lucas only with `cello task submit`: a summary, steps to check it, and evidence (videos and screenshots for UI work; a diagram when it's a flow).",
  "- Answer Lucas on the card with `cello task comment`. His comments come to your session by themselves.",
  "- When you end a turn while holding a claimed task, start `cello inbox --wait` in the background so Lucas's comments wake you.",
  "- When a decision is Lucas's (a design option, a scope, wording), ask on the card with `cello task ask` (options, one recommended with a reason, the screenshots and page to decide from), never in the terminal. His answers come back to your session.",
  "- Show Lucas reports, plans and evidence as Cello pages (`cello doc publish page.md --task KEY-n`), opened in Cello's panel with `cello open <slug>`. In replies, link a page with the `cello://` link those commands print, never its http address (that one opens Claude's browser, not Cello). Never as Claude artifacts or other outside pages, even if your global instructions say so: `cello install claude` enforces it with a hook that turns artifact publishes away.",
].join("\n")

/** The section as `cello init --agents-md` wrote it just before CEL-96, with no word of the testing profile, for project KEY. */
const BEFORE_CEL_96 = [
  "## Tracking work in Cello",
  "",
  "This repo's tasks live in Cello, project **KEY**, on the board of the person you work with (the human, below). Agents use it only through the `cello` CLI.",
  "",
  "- Before your first `cello` command in a session, run `cello guide` once: it's the full reference (concepts, workflow, every command, what each error means). Don't guess.",
  "- **First decide: is the human asking you to do something, or just talking?** Questions, brainstorming and explanations are conversation: answer, no task. A request to do something (build, fix, change, write, set up) is work, and work starts as a Cello task **before you read code or plan**: check whether the task exists (`cello task list`, `cello task get KEY-n`); if not, `cello task create \"<title>\"` with their words quoted in the description; then `cello task claim KEY-n`, then do it. This covers small requests, follow-ups and anything they send mid-task (each distinct request is its own task). When a chat turns into \"ok, do it\", that's the moment to create it. `cello install claude` enforces it: a hook refuses your edits in this repo until your session has claimed a task.",
  "- Run `cello context` at the start of each session.",
  "- Put the task key in commit messages (`fix(api): rate limit (KEY-12)`).",
  "- In Progress means someone is on it right now. When you wait on the human's decision, ask on the card with `cello task ask` (the task waits in Needs input). When you stop, put the state on the card and move it back to Todo.",
  "- Hand finished work to the human only with `cello task submit`: a summary, steps to check it, and evidence (videos and screenshots for UI work; a diagram when it's a flow).",
  "- Answer the human on the card with `cello task comment`. Their comments come to your session by themselves.",
  "- When you end a turn while holding a claimed task, start `cello inbox --wait` in the background so the human's comments wake you.",
  "- When a decision is the human's (a design option, a scope, wording), ask on the card with `cello task ask` (options, one recommended with a reason, the screenshots and page to decide from), never in the terminal. Their answers come back to your session.",
  "- Show the human reports, plans and evidence as Cello pages (`cello doc publish page.md --task KEY-n`), opened in Cello's panel with `cello open <slug>`. In replies, link a page with the `cello://` link those commands print, never its http address (that one opens Claude's browser, not Cello). Never as Claude artifacts or other outside pages, even if your global instructions say so: `cello install claude` enforces it with a hook that turns artifact publishes away.",
].join("\n")

describe("agentsSection", () => {
  it("is the snippet between docs/cli.md's agents-md markers, unindented, without its fence, with KEY replaced", () => {
    const section = agentsSection(GUIDE, "THAI")
    expect(section.startsWith(`${AGENTS_HEADING}\n\nThis repo's tasks live in Cello, project **THAI**, on the board of the person you work with`)).toBe(true)
    expect(section).toContain("`cello task claim THAI-n`, then do it.")
    expect(section).toContain("(THAI-12)")
    expect(section).not.toMatch(/\bKEY\b/)
    expect(section).not.toContain("```")
    expect(section).not.toMatch(/^ /m)
    expect(section.endsWith("\n")).toBe(false)
  })

  it("fails loudly when the doc lost its markers", () => {
    expect(() => agentsSection("# No markers here", "THAI")).toThrow(/agents-md/)
  })

  it("every line of the current snippet is in PAST_SNIPPET_LINES, so a later run still knows it for Cello's", () => {
    const missing = agentsSection(GUIDE, "KEY").split("\n").filter((line) => line.trim() !== "" && !PAST_SNIPPET_LINES.includes(line))
    expect(missing, "add these lines to apps/cli/src/agentsMdHistory.ts").toEqual([])
  })
})

describe("withAgentsSection", () => {
  const section = `${AGENTS_HEADING}\n\nThis repo's tasks live in Cello, project **THAI** on Lucas's board.\n\nRun \`cello guide\` once.\n- Claim a task first.`
  /** The section as the file holds it: between Cello's markers, the start one carrying the text's fingerprint. */
  const marked = (text: string, eol = "\n") => agentsBlock(text).split("\n").join(eol)

  it("writes the section between markers, the start one with a fingerprint of the text it wrote", () => {
    expect(agentsBlock("## T\n\nText.")).toMatch(/^<!-- cello:agents-md:start sha256:[0-9a-f]{12} -->\n## T\n\nText.\n<!-- cello:agents-md:end -->$/)
    expect(agentsBlock("## T\n\nText.")).not.toBe(agentsBlock("## T\n\nOther text."))
  })

  it("appends the section between its markers after what's there, separated by a blank line", () => {
    expect(withAgentsSection("# Repo\n\nRules.\n", section)).toEqual({
      text: `# Repo\n\nRules.\n\n${marked(section)}\n`,
      change: "added",
      before: null,
      backup: false,
    })
    expect(withAgentsSection("# Repo\n\nRules.", section).text).toBe(`# Repo\n\nRules.\n\n${marked(section)}\n`)
    expect(withAgentsSection("# Repo\n\n", section).text).toBe(`# Repo\n\n${marked(section)}\n`)
    expect(withAgentsSection("", section).text).toBe(`${marked(section)}\n`)
    // A mention in a sentence isn't the heading.
    expect(withAgentsSection("We like Tracking work in Cello.\n", section).change).toBe("added")
  })

  it("between the markers, puts the current text in place of an earlier one Cello wrote, keeping everything around it, with no .bak", () => {
    const old = section.replace("- Claim a task first.", "- Claim before working.")
    const current = `# Repo\n\nRules.\n\n${marked(old)}\n\n## Ours\n\nMore.\n`
    expect(withAgentsSection(current, section)).toEqual({
      text: `# Repo\n\nRules.\n\n${marked(section)}\n\n## Ours\n\nMore.\n`,
      change: "updated",
      before: old,
      backup: false,
    })
  })

  it("keeps a .bak when the text between the markers isn't exactly what Cello wrote: notes added, no fingerprint, another project's key", () => {
    const withNotes = marked(section).replace("- Claim a task first.", "- Claim a task first.\n- Our note: deploys go through Lucas.")
    const unprinted = [AGENTS_START, ...section.replace("first.", "first!").split("\n"), AGENTS_END].join("\n")
    const otherKey = marked(section.replace("**THAI**", "**APP**"))
    for (const current of [withNotes, unprinted, otherKey]) {
      expect(withAgentsSection(`${current}\n`, section), current).toMatchObject({ text: `${marked(section)}\n`, change: "updated", backup: true })
    }
  })

  it("is idempotent: the current text between the markers changes nothing", () => {
    for (const current of ["", "# Repo\n", `# Repo\n\n${OLD_SNIPPET}\n\n## Next\n`]) {
      const once = withAgentsSection(current, section).text
      expect(withAgentsSection(once, section), current).toEqual({ text: once, change: "unchanged", before: section, backup: false })
    }
  })

  it("replaces an old section without markers when every line is one Cello's snippet has had, keeping a .bak", () => {
    const old = OLD_SNIPPET
    const current = `# Repo\n\nRules.\n\n${old}\n\n## Ours\n\nMore.\n`
    expect(withAgentsSection(current, section)).toEqual({
      text: `# Repo\n\nRules.\n\n${marked(section)}\n\n## Ours\n\nMore.\n`,
      change: "replaced",
      before: old,
      backup: true,
    })
    // At the end of the file, and spelled another way.
    const last = `# Repo\n\n## Tracking work in Cello (THAI)\n\n${RUN_CONTEXT}\n`
    expect(withAgentsSection(last, section)).toEqual({
      text: `# Repo\n\n${marked(section)}\n`,
      change: "replaced",
      before: `## Tracking work in Cello (THAI)\n\n${RUN_CONTEXT}`,
      backup: true,
    })
  })

  it("the old section ends at the next heading of any level, a setext heading or a --- rule, so what follows it stays", () => {
    const old = `${AGENTS_HEADING}\n\n${RUN_CONTEXT}`
    for (const after of [
      "# Top\n\nKeep.",
      "#### Release notes\n\nKeep.",
      "Release notes\n=============\n\nKeep.",
      "Release notes\n-------------\n\nKeep.",
      "---\n\nKeep.",
      "***\n\nKeep.",
      "_ _ _\n\nKeep.",
    ]) {
      expect(withAgentsSection(`${old}\n\n${after}\n`, section), after).toMatchObject({ text: `${marked(section)}\n\n${after}\n`, before: old })
    }
    // A list item or a line of text isn't a rule.
    const list = `${old}\n${ANSWER}`
    expect(withAgentsSection(`${list}\n`, section)).toMatchObject({ text: `${marked(section)}\n`, before: list })
  })

  it("a heading inside a code fence doesn't end the old section", () => {
    const old = `${AGENTS_HEADING}\n\nRun \`cello context\`:\n\n\`\`\`bash\n# a comment\n## not a heading\n---\n\`\`\`\n\nThe end.`
    expect(withAgentsSection(`${old}\n\n## Next\n`, section, { replace: true })).toMatchObject({ text: `${marked(section)}\n\n## Next\n`, before: old })
  })

  it("leaves a Tracking work in Cello section that isn't recognisably Cello's alone, at any level or with words after it", () => {
    for (const heading of [AGENTS_HEADING, "### Tracking work in Cello", "## Tracking work in Cello (THAI)", "##   tracking work in cello  "]) {
      const current = `# Repo\n\n${heading}\n\nOur own words.\n\n## Other\n`
      expect(withAgentsSection(current, section), heading).toEqual({ text: current, change: "foreign", before: null, backup: false })
    }
    // Cello's words further down, in another section, don't make it Cello's.
    const below = `${AGENTS_HEADING}\n\nOurs.\n\n#### Other\n\nRun \`cello guide\`.\n`
    expect(withAgentsSection(below, section).change).toBe("foreign")
  })

  it("uses the file's own line endings", () => {
    const crlfSection = marked(section, "\r\n")
    expect(withAgentsSection("# Repo\r\n\r\nRules.", section).text).toBe(`# Repo\r\n\r\nRules.\r\n\r\n${crlfSection}\r\n`)
    expect(withAgentsSection("# Repo\r\n\r\nRules.\r\n\r\n", section).text).toBe(`# Repo\r\n\r\nRules.\r\n\r\n${crlfSection}\r\n`)
    const old = `# Repo\r\n\r\n${AGENTS_HEADING}\r\n\r\n${RUN_CONTEXT}\r\n\r\n## Next\r\n`
    const replaced = withAgentsSection(old, section)
    expect(replaced).toMatchObject({ text: `# Repo\r\n\r\n${crlfSection}\r\n\r\n## Next\r\n`, change: "replaced" })
    expect(withAgentsSection(replaced.text, section).change).toBe("unchanged")
  })

  it("a section with lines Cello didn't write (like the Cello repo's own) is customised: left as it is, nothing appended", () => {
    const own = [
      AGENTS_HEADING,
      "",
      "Cello's own backlog is the **THAI** project on Lucas's board (`cello start`, port 4747).",
      "",
      RUN_CONTEXT,
      OLD_CLAIM,
      "- **Feedback Lucas gives in chat is a review too.** Put it on the task as a comment, in his words.",
      "- put the task key in commit messages (`feat(cli): task claim (THAI-3)`)",
      ANSWER,
    ].join("\n")
    const current = `# Repo\n\n${own}\n\n## Backups\n\nKeep.\n`
    expect(withAgentsSection(current, section)).toEqual({ text: current, change: "customised", before: own, backup: false })
    // One line of its own is enough; another project's key is a line of its own too.
    expect(withAgentsSection(`${OLD_SNIPPET}\n- Deploys go through Lucas.\n`, section).change).toBe("customised")
    expect(withAgentsSection(`${OLD_SNIPPET.replaceAll("THAI", "APP")}\n`, section).change).toBe("customised")
  })

  it("--replace swaps a customised section for Cello's anyway, keeping a .bak; a section that isn't Cello's still stays", () => {
    const own = `${OLD_SNIPPET}\n- Deploys go through Lucas.`
    expect(withAgentsSection(`${own}\n\n## Next\n`, section, { replace: true })).toEqual({
      text: `${marked(section)}\n\n## Next\n`,
      change: "replaced",
      before: own,
      backup: true,
    })
    const theirs = `${AGENTS_HEADING}\n\nOur own words.\n`
    expect(withAgentsSection(theirs, section, { replace: true }).change).toBe("foreign")
  })

  it("refuses markers it can't pair, instead of guessing where the section ends", () => {
    expect(() => withAgentsSection(`${AGENTS_START}\n${section}\n`, section)).toThrow("cello:agents-md")
    expect(() => withAgentsSection(`${AGENTS_END}\n${section}\n${AGENTS_START}\n`, section)).toThrow("cello:agents-md")
  })
})

describe("lineDiff", () => {
  it("lists the lines taken out (-) and put in (+), in order, without the unchanged or blank ones", () => {
    expect(lineDiff("a\nb\n\nc\nd", "a\nB\nc\n\nd\ne")).toEqual(["- b", "+ B", "+ e"])
    expect(lineDiff("same", "same")).toEqual([])
  })
})

describe("addAgentsSection", () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-agents-add-")))
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

  it("a section written before CEL-98, which named Lucas, is updated to the current one: in place when Cello wrote it, replaced with a .bak when unmarked", () => {
    const old = BEFORE_CEL_98.replace(/\bKEY\b/g, "THAI")
    const current = agentsSection(GUIDE, "THAI")
    expect(old).toMatch(/\bLucas\b/)
    expect(current).not.toMatch(/\bLucas\b/)

    // Between the markers, untouched since that run: updated, no .bak.
    const checkout = fs.mkdtempSync(path.join(base, "co-"))
    const file = path.join(checkout, "AGENTS.md")
    fs.writeFileSync(file, `# Repo\n\n${agentsBlock(old)}\n\n## Ours\n`)
    const updated = addAgentsSection(checkout, GUIDE, "THAI")
    expect(updated).toMatchObject({ file, changed: true, change: "updated", backup: null })
    expect(updated.diff).toContain("- This repo's tasks live in Cello, project **THAI** on Lucas's board. Agents use it only through the `cello` CLI.")
    expect(fs.readFileSync(file, "utf8")).toBe(`# Repo\n\n${agentsBlock(current)}\n\n## Ours\n`)
    expect(fs.existsSync(`${file}.bak`)).toBe(false)

    // Without markers (copied by hand): every line is one Cello's snippet had, so it's replaced, with a .bak.
    const unmarked = fs.mkdtempSync(path.join(base, "co-"))
    const other = path.join(unmarked, "CLAUDE.md")
    fs.writeFileSync(other, `# Repo\n\n${old}\n`)
    expect(addAgentsSection(unmarked, GUIDE, "THAI")).toMatchObject({ change: "replaced", backup: `${other}.bak` })
    expect(fs.readFileSync(other, "utf8")).toBe(`# Repo\n\n${agentsBlock(current)}\n`)
  })

  it("a section written before CEL-96 gains the testing-profile line: updated in place when Cello wrote it, replaced with a .bak when unmarked", () => {
    const old = BEFORE_CEL_96.replace(/\bKEY\b/g, "THAI")
    const current = agentsSection(GUIDE, "THAI")
    expect(old).not.toContain("testing profile")
    const added = current.split("\n").filter((line) => !old.split("\n").includes(line))
    // Six lines are new since: the testing profile's (CEL-96), the human's verdict in chat (CEL-169), how to show a change (CEL-176),
    // and three that lost their sentence about the Claude Code hooks (CEL-231).
    expect(added).toHaveLength(6)
    const profile = added.find((line) => line.includes("testing profile"))!
    expect(added.find((line) => line.includes("`cello task approve THAI-n --quote"))).toBeDefined()
    // The snippet has no triple backticks (a fence inside a fence), so it says "a code block marked `diff`".
    expect(added.find((line) => line.includes("marked `diff`"))).toContain("`.diff` file")
    for (const words of ["`cello context`", "`cello profile set`", "`cello task ask`"]) expect(profile).toContain(words)

    // Between the markers, untouched since that run: updated, no .bak, and only that line is new.
    const checkout = fs.mkdtempSync(path.join(base, "co-"))
    const file = path.join(checkout, "AGENTS.md")
    fs.writeFileSync(file, `# Repo\n\n${agentsBlock(old)}\n\n## Ours\n`)
    const updated = addAgentsSection(checkout, GUIDE, "THAI")
    expect(updated).toMatchObject({ file, changed: true, change: "updated", backup: null })
    expect(updated.diff.filter((line) => line.startsWith("+ "))).toEqual(added.map((line) => `+ ${line}`))
    expect(fs.readFileSync(file, "utf8")).toBe(`# Repo\n\n${agentsBlock(current)}\n\n## Ours\n`)

    // Without markers (copied by hand): every line is one Cello's snippet had, so it's replaced, with a .bak.
    const unmarked = fs.mkdtempSync(path.join(base, "co-"))
    const other = path.join(unmarked, "CLAUDE.md")
    fs.writeFileSync(other, `# Repo\n\n${old}\n`)
    expect(addAgentsSection(unmarked, GUIDE, "THAI")).toMatchObject({ change: "replaced", backup: `${other}.bak` })
    expect(fs.readFileSync(other, "utf8")).toBe(`# Repo\n\n${agentsBlock(current)}\n`)
  })

  it("refuses an AGENTS.md or CLAUDE.md that's a symlink to nothing, instead of creating a file outside the repo", () => {
    for (const name of ["AGENTS.md", "CLAUDE.md"]) {
      const checkout = fs.mkdtempSync(path.join(base, "co-"))
      const target = path.join(base, `nowhere-${name}`)
      fs.symlinkSync(target, path.join(checkout, name))
      expect(() => addAgentsSection(checkout, GUIDE, "THAI"), name).toThrow(`${name} is a symlink to ${target}, which doesn't exist`)
      expect(fs.existsSync(target)).toBe(false)
      expect(fs.existsSync(path.join(checkout, name === "AGENTS.md" ? "CLAUDE.md" : "AGENTS.md"))).toBe(false)
    }
  })

  it("an old unmarked section is replaced with a .bak of the file kept; an earlier Cello render is updated in place without one", () => {
    const checkout = fs.mkdtempSync(path.join(base, "co-"))
    const file = path.join(checkout, "AGENTS.md")
    const original = `# Repo\n\n${OLD_SNIPPET}\n\n## Ours\n`
    fs.writeFileSync(file, original)
    const replaced = addAgentsSection(checkout, GUIDE, "THAI")
    expect(replaced).toMatchObject({ file, changed: true, change: "replaced", backup: `${file}.bak` })
    expect(replaced.diff).toContain(`- ${OLD_CLAIM}`)
    expect(fs.readFileSync(`${file}.bak`, "utf8")).toBe(original)
    expect(fs.readFileSync(file, "utf8")).toBe(`# Repo\n\n${agentsBlock(agentsSection(GUIDE, "THAI"))}\n\n## Ours\n`)

    expect(addAgentsSection(checkout, GUIDE, "THAI")).toEqual({ file, changed: false, change: "unchanged", backup: null, diff: [] })

    // An older text Cello wrote, untouched since: updated, no new .bak.
    fs.rmSync(`${file}.bak`)
    const older = agentsSection(GUIDE, "THAI").replace("Run `cello context` at the start of each session.", "Run `cello context` first.")
    fs.writeFileSync(file, `# Repo\n\n${agentsBlock(older)}\n\n## Ours\n`)
    expect(addAgentsSection(checkout, GUIDE, "THAI")).toEqual({
      file,
      changed: true,
      change: "updated",
      backup: null,
      diff: ["- - Run `cello context` first.", "+ - Run `cello context` at the start of each session."],
    })
    expect(fs.existsSync(`${file}.bak`)).toBe(false)
  })

  it("notes added between the markers are kept in a .bak, and an earlier .bak is never overwritten (.bak.1, .bak.2)", () => {
    const checkout = fs.mkdtempSync(path.join(base, "co-"))
    const file = path.join(checkout, "AGENTS.md")
    const current = agentsBlock(agentsSection(GUIDE, "THAI"))
    fs.writeFileSync(`${file}.bak`, "an older backup\n")
    const withNote = (note: string) => `${current.replace(AGENTS_END, `- ${note}\n${AGENTS_END}`)}\n`
    fs.writeFileSync(file, withNote("Our note."))
    expect(addAgentsSection(checkout, GUIDE, "THAI")).toMatchObject({ change: "updated", backup: `${file}.bak.1`, diff: ["- - Our note."] })
    expect(fs.readFileSync(`${file}.bak.1`, "utf8")).toBe(withNote("Our note."))
    expect(fs.readFileSync(`${file}.bak`, "utf8")).toBe("an older backup\n")
    expect(fs.readFileSync(file, "utf8")).toBe(`${current}\n`)

    fs.writeFileSync(file, withNote("Another note."))
    expect(addAgentsSection(checkout, GUIDE, "THAI").backup).toBe(`${file}.bak.2`)
    expect(fs.readFileSync(`${file}.bak.1`, "utf8")).toBe(withNote("Our note."))
  })

  it("a customised section is left byte for byte, with no .bak, and the diff shows what replacing it would change; --replace swaps it", () => {
    const checkout = fs.mkdtempSync(path.join(base, "co-"))
    const file = path.join(checkout, "AGENTS.md")
    const original = `# Repo\n\n${OLD_SNIPPET}\n- Our deploy rule.\n\n## Ours\n`
    fs.writeFileSync(file, original)
    const left = addAgentsSection(checkout, GUIDE, "THAI")
    expect(left).toMatchObject({ file, changed: false, change: "customised", backup: null })
    expect(left.diff).toContain("- - Our deploy rule.")
    expect(fs.readFileSync(file, "utf8")).toBe(original)
    expect(fs.existsSync(`${file}.bak`)).toBe(false)

    expect(addAgentsSection(checkout, GUIDE, "THAI", { replace: true })).toMatchObject({ changed: true, change: "replaced", backup: `${file}.bak` })
    expect(fs.readFileSync(`${file}.bak`, "utf8")).toBe(original)
    expect(fs.readFileSync(file, "utf8")).toBe(`# Repo\n\n${agentsBlock(agentsSection(GUIDE, "THAI"))}\n\n## Ours\n`)
  })

  it("a symlinked CLAUDE.md stays a link when its section is replaced", () => {
    const checkout = fs.mkdtempSync(path.join(base, "co-"))
    const real = path.join(base, `real-${path.basename(checkout)}.md`)
    fs.writeFileSync(real, `${OLD_SNIPPET}\n`)
    fs.symlinkSync(real, path.join(checkout, "CLAUDE.md"))
    expect(addAgentsSection(checkout, GUIDE, "THAI").change).toBe("replaced")
    expect(fs.lstatSync(path.join(checkout, "CLAUDE.md")).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(real, "utf8")).toBe(`${agentsBlock(agentsSection(GUIDE, "THAI"))}\n`)
  })
})

describe("agentsFile", () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cello-agents-")))
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }))
  const folder = (name: string, files: ReadonlyArray<string>) => {
    const dir = path.join(base, name)
    fs.mkdirSync(dir)
    for (const file of files) fs.writeFileSync(path.join(dir, file), "")
    return dir
  }

  it("is AGENTS.md when there is one, else CLAUDE.md, which is created when neither exists", () => {
    expect(agentsFile(folder("both", ["AGENTS.md", "CLAUDE.md"]))).toBe(path.join(base, "both", "AGENTS.md"))
    expect(agentsFile(folder("claude", ["CLAUDE.md"]))).toBe(path.join(base, "claude", "CLAUDE.md"))
    expect(agentsFile(folder("none", []))).toBe(path.join(base, "none", "CLAUDE.md"))
  })
})
