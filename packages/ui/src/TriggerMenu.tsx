import {
  TriggerMenu as BaseMenu,
  TriggerMenuContent as BaseContent,
  TriggerMenuEmpty as BaseEmpty,
  TriggerMenuItem as BaseItem,
  TriggerMenuList as BaseList,
  TriggerMenuStatus as BaseStatus,
  textFieldAdapter as baseTextFieldAdapter,
} from "@ui-sdk/react/trigger-menu"
import type { ComponentProps } from "react"
import { popupLook } from "./Menu.tsx"

export type { TextEditorAdapter, TriggerDefinition, TriggerMenuDataItem } from "@ui-sdk/react/trigger-menu"

/** Suggestions at the caret when a trigger such as @ is typed in a field: the chat composer's task mentions. */
export const TriggerMenu = BaseMenu

/** Connects a TriggerMenu to a textarea or input you render yourself (`editor`), keeping the field's own look. */
export const textFieldAdapter = baseTextFieldAdapter

/** A TriggerMenu's list, which renders its items. */
export const TriggerMenuList = BaseList

/** The floating panel of a TriggerMenu's suggestions, above the field by default. */
export function TriggerMenuContent(props: Omit<ComponentProps<typeof BaseContent>, "className">) {
  return <BaseContent side="top" align="start" sideOffset={6} {...props} className={`${popupLook} max-h-72 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto`} />
}

/** One suggestion in a TriggerMenuList; `label` is what it's matched by. */
export function TriggerMenuItem(props: Omit<ComponentProps<typeof BaseItem>, "className">) {
  return <BaseItem {...props} className="flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-ink outline-none data-highlighted:bg-hover data-disabled:opacity-50" />
}

/** What a TriggerMenu says when nothing matches. */
export function TriggerMenuEmpty(props: Omit<ComponentProps<typeof BaseEmpty>, "className">) {
  return <BaseEmpty {...props} className="px-2 py-1 text-muted" />
}

/** The count of suggestions, said to screen readers only. */
export function TriggerMenuStatus(props: Omit<ComponentProps<typeof BaseStatus>, "className">) {
  return (
    <span className="sr-only">
      <BaseStatus {...props} />
    </span>
  )
}
