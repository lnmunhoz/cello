# @cello/ui

Cello's design system: the UI primitives, the design tokens and the motion timings. Only `apps/web` imports it.

## Before you build UI

1. Find the control in [COMPONENTS.md](COMPONENTS.md). When a row fits, use it and pick its `variant` and `size`.
2. When one is close but needs another look, add a variant to it.
3. When nothing fits, add a component here, then use it from the app.

## Rules

- **Import from `@cello/ui`**, plus `@cello/ui/motion` for timings in JS. The app imports `@cello/ui/tokens.css` once, in `apps/web/src/index.css`.
- **Primitives own their look.** Pick a `variant` or `size`; their props leave out `className` and `style`. Margins, widths and grid placement go on the parent element.
- **Use the primitive for the control:** `<Button>` for a button, `<Input>`, `<SearchInput>` or `<Textarea>` for a field (inside a `<Field>` for its label, hint and error), `<Dialog>` for a modal, and `Checkbox`, `Switch`, `Select`, `Menu`, `Popover`, `Tooltip`, `Collapsible` and `ScrollArea` for theirs. A button that isn't button-shaped has its own: `RowButton` for a row of several pieces, `ImageButton` for a picture that opens large, `ChipButton` for a chip you press. Raw `<button>`, `<input>` and `<dialog>` in the app are the old way, kept only in files the allow-list names.
- **Name a button on hover with its `tooltip` prop**, never a native `title`; `shortcut` adds its keys to the tooltip and `aria-keyshortcuts`. An icon button keeps its `aria-label` too.
- **Keyboard shortcuts** come from here as well: `useShortcut`, `useShortcutHint` and `formatShortcut` are the library's, re-exported.
- **Variant or new component:** the same control with another look (a tone, a density, a toolbar size) is a variant in its `variants()` table. Different behaviour, parts, role or props is a new component.
- **Behaviour comes from `@ui-sdk/react`** (vercel-labs/ui). Before writing focus handling, dismissal, keyboard navigation, positioning or ARIA by hand, find the part in `node_modules/@ui-sdk/react/docs/llms.txt` (from this folder) and read its page in `docs/components/`. Wrap it here with our look.
- **Tokens only.** Colours, shadows and the font are the utilities `src/tokens.css` defines (`bg-surface`, `text-muted`, `border-line`, `bg-accent`, `shadow-card`, `shadow-pop`). A new colour is a token in `:root`, `.dark` and `@theme inline`, never a hex in a class. Sizes and spacing use Tailwind's scale; an arbitrary value (`h-[52px]`) only where no step fits.
- **Motion:** in CSS, `duration-(--motion-fast|base|slow)` and `ease-motion-out|in-out`; in JS, `duration`, `easing`, `spring` and `layoutTransition` from `@cello/ui/motion`. Animations run only when an event arrives, a change arrives from the CLI, or as a short transition answering the human's own action (a menu opening, a drop, a submit). An idle page runs none. Reduced motion sets the durations to zero.

## Our own, on purpose

Two primitives don't wrap the library, and stay that way:

- `ColorPicker`: ten named swatches a label or project picks from. The library's colour picker is a full colour canvas.
- `ResizeHandle` and `resize.ts`: panels sized against each other (the room a panel leaves for the board, a sibling panel's minimum, widths remembered per device). The library's resizable panels don't cover that.

## What stays in the app

This package imports React, `@ui-sdk/react` and `lucide-react`, nothing else. What needs the router, the board's data or the app's storage stays in `apps/web/src`; the look lives here and the wiring there:

- `components/LinkButton.tsx`: a router `Link` drawn with `buttonLook`. `components/TabLink.tsx`: route tabs.
- `components/StatusIcon.tsx`, `components/PriorityIcon.tsx`: they draw the board's own types.
- `lib/useStoredWidth.ts`: a `ResizeHandle`'s width, remembered in localStorage.
- `markdown/`: rendering markdown with task keys, viewer links, diffs and Mermaid.

## Adding a component

1. Write `src/<Name>.tsx` on the `@ui-sdk/react` part. Declare its looks with `variants()`, and type its props as `Omit<ComponentProps<typeof Base>, "className" | "style"> & VariantProps<typeof look>`.
2. Start every export with a JSDoc whose first sentence says when to use it. That sentence is its row in COMPONENTS.md.
3. Add `export * from "./<Name>.tsx"` to `src/index.ts`.
4. Run `bun run docs:ui`. `src/componentIndex.test.ts` fails while COMPONENTS.md is stale or an export has no JSDoc.
5. Test behaviour you add beyond the library's in a unit test beside the file; looks are checked by the e2e suite in Docker. A test that renders a component needs `react-dom`, which this package may not import, so it goes in `apps/web/src/components/ui.test.ts`.

Tailwind finds the classes in this folder through the `@source` line in `src/tokens.css`, and React Compiler compiles it like the app's own files.

## What enforces this

- `scripts/ui-rules.test.ts`: no `className` on a `@cello/ui` component in the app, no native `title` on a Button, no new raw `<button>`, no `@ui-sdk/*` import outside this package, no hard-coded `duration-<n>` class. Its allow-lists only shrink: convert a file, then delete its line.
- `scripts/boundaries.test.ts`: what this package may import, and that only the web app imports it.
