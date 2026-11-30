// A project's Settings tab (CEL-164), after Activity: its labels.
// The main Settings keeps what isn't per project.
import { projectByKey } from "@cello/client/sync/selectors"
import { useParams } from "@tanstack/react-router"
import { Centered } from "../app/Home.tsx"
import { NotFound } from "../app/NotFound.tsx"
import { useBoard } from "../lib/hooks.ts"
import { ProjectLabels } from "./Labels.tsx"
import { Section, SettingsColumn } from "./Section.tsx"

export function ProjectSettings() {
  const { projectKey } = useParams({ from: "/$projectKey" })
  const board = useBoard()
  if (!board) return <Centered>Loading…</Centered>
  const project = projectByKey(board, projectKey)
  if (!project) return <NotFound title={`No project with the key ${projectKey.toUpperCase()}`} />
  return (
    // Keyed on the project, so a draft (a half-typed label) never carries to another project's page.
    <SettingsColumn key={project.key}>
      <Section title="Labels" description="This project's labels: its kinds, areas and milestones.">
        <ProjectLabels project={project} />
      </Section>
    </SettingsColumn>
  )
}
