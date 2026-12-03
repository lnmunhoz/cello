// A chat message's files (CEL-245): in the composer, each image as a thumbnail that opens full size and every other
// file as a chip, with an × to take it out; in a sent message, chips only (the page has no copy of the file).
import type { ChatFileInfo } from "@cello/domain/chat"
import { formatBytes } from "@cello/text/bytes"
import { Button, Chip, ImageButton } from "@cello/ui"
import type { ReactNode } from "react"
import { FileIcon, FileTextIcon, FileVideoIcon, ImageIcon, LoaderIcon, XIcon } from "lucide-react"
import { openImageModal } from "../viewer/imageModal.ts"
import type { ComposerFile } from "./chatFiles.ts"

const iconOf = (type: string) => {
  const look = "size-3 shrink-0"
  if (type.startsWith("image/")) return <ImageIcon aria-hidden className={look} />
  if (type.startsWith("video/")) return <FileVideoIcon aria-hidden className={look} />
  if (type === "application/pdf" || type.startsWith("text/")) return <FileTextIcon aria-hidden className={look} />
  return <FileIcon aria-hidden className={look} />
}

/** A sent message's files, as chips: name and size. */
export function SentFiles({ files }: { readonly files: ReadonlyArray<ChatFileInfo> }) {
  if (files.length === 0) return null
  return (
    <ul aria-label="Attached files" data-chat-files="" className="mt-1.5 flex flex-wrap gap-1.5">
      {files.map((file, i) => (
        <li key={`${file.name}-${i}`} className="max-w-full">
          <Chip size="sm" icon={iconOf(file.type)} data-chat-file={file.name}>
            {file.name} · {formatBytes(file.size)}
          </Chip>
        </li>
      ))}
    </ul>
  )
}

/**
 * A pill with an × that takes it out of the composer: a file, or the task in context. `data` names it for tests.
 */
export function RemovableChip({
  icon,
  label,
  removeLabel,
  onRemove,
  disabled,
  ...data
}: {
  readonly icon?: ReactNode
  readonly label: ReactNode
  readonly removeLabel: string
  readonly onRemove: () => void
  readonly disabled?: boolean
  readonly [attr: `data-${string}`]: string | undefined
}) {
  return (
    <span {...data} className="inline-flex h-[22px] max-w-full min-w-0 shrink items-center gap-1 rounded-full border border-line pr-1 pl-2 text-xs whitespace-nowrap text-muted tabular-nums">
      {icon}
      <span className="truncate">{label}</span>
      <Button variant="dismiss" size="iconXs" aria-label={removeLabel} onClick={onRemove} disabled={disabled}>
        <XIcon aria-hidden className="size-3" />
      </Button>
    </span>
  )
}

/** The composer's files: images as thumbnails with an × on their corner, the rest as chips with one inside; one still saving shows a spinner. */
export function ComposerFiles({ files, onRemove }: { readonly files: ReadonlyArray<ComposerFile>; readonly onRemove: (key: string) => void }) {
  if (files.length === 0) return null
  const images = files.filter((f) => f.preview !== null)
  return (
    <ul aria-label="Files to send" data-chat-composer-files="" className="flex flex-wrap items-center gap-2 px-3 pt-2">
      {files.map((file) => (
        <li key={file.key} data-chat-composer-file={file.name} data-saving={file.id === null ? "" : undefined} className="relative max-w-full min-w-0">
          {file.preview !== null ? (
            <>
              <ImageButton
                variant="thumb"
                size="sm"
                aria-label={`Open ${file.name}`}
                onClick={(e) => openImageModal(images.map((f) => ({ url: f.preview!, title: f.name })), images.indexOf(file), e.currentTarget)}
              >
                <img src={file.preview} alt="" className="size-full object-cover object-top" />
              </ImageButton>
              <span className="absolute -top-1.5 -right-1.5 rounded-full bg-raised">
                <Button variant="dismiss" size="iconXs" aria-label={`Remove ${file.name}`} onClick={() => onRemove(file.key)}>
                  <XIcon aria-hidden className="size-3" />
                </Button>
              </span>
            </>
          ) : (
            <RemovableChip icon={iconOf(file.type)} label={`${file.name} · ${formatBytes(file.size)}`} removeLabel={`Remove ${file.name}`} onRemove={() => onRemove(file.key)} />
          )}
          {file.id === null ? (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded bg-raised/60" aria-label={`Attaching ${file.name}`}>
              <LoaderIcon aria-hidden className="size-3.5 animate-spin text-muted" />
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
