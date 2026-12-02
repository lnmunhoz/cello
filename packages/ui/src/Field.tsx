import { FieldDescription, FieldError, FieldLabel, Field as BaseField } from "@ui-sdk/react/field"
import type { ReactNode } from "react"

/**
 * A labelled form row with an optional hint or error under it. The library joins the control inside to its label
 * and to the hint or error, and marks it invalid while there's an error, so the control needs no id.
 */
export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <BaseField invalid={Boolean(error)} className="flex flex-col gap-1.5">
      <FieldLabel className="text-xs font-medium text-muted">{label}</FieldLabel>
      {children}
      {error ? (
        <FieldError match role="alert" className="text-xs text-danger">
          {error}
        </FieldError>
      ) : hint ? (
        <FieldDescription className="text-xs text-faint">{hint}</FieldDescription>
      ) : null}
    </BaseField>
  )
}
