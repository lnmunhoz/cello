import { useNavigate, useParams, useSearch } from "@tanstack/react-router"
import { useStored, writeStored } from "../lib/storage.ts"
import { layoutKey, layoutOf, searchFor, type Layout } from "./layout.ts"

/**
 * The layout the Issues tab shows (`?layout`, else the one saved for this project), and how to pick
 * another: it's saved on this device and put in the URL.
 */
export const useLayout = () => {
  const { projectKey } = useParams({ from: "/$projectKey" })
  const key = layoutKey(projectKey)
  const layout = layoutOf(useSearch({ from: "/$projectKey" }), useStored(key))
  const navigate = useNavigate()
  const pick = (next: Layout) => {
    writeStored(key, next)
    void navigate({ to: ".", search: (prev) => ({ ...prev, ...searchFor(next) }) })
  }
  return { layout, pick }
}
