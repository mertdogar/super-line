import { Download, FileText } from 'lucide-react'
import type { Attachment } from '@/contract'
import { useOrgId } from '@/lib/chat'
import { fileUrl, isImage, sizeLabel } from '@/lib/files'

/** The files of one message: images in place, everything else as a download. */
export function Attachments({ attachments }: { attachments: Attachment[] }): React.JSX.Element | null {
  const orgId = useOrgId()
  if (attachments.length === 0) return null
  return (
    <div className="mt-1 flex flex-wrap items-start gap-2">
      {attachments.map((attachment) => {
        const url = fileUrl(orgId, attachment.id)
        // A fixed height, so the list does not jump when the picture arrives.
        if (isImage(attachment.type))
          return (
            <a key={attachment.id} href={url} target="_blank" rel="noreferrer" title={attachment.name} className="max-w-full">
              <img
                src={url}
                alt={attachment.name}
                loading="lazy"
                className="h-48 min-w-24 max-w-full rounded-md border bg-muted object-contain"
              />
            </a>
          )
        return (
          <a
            key={attachment.id}
            href={url}
            download={attachment.name}
            className="flex w-64 max-w-full items-center gap-3 rounded-md border bg-background p-2 hover:bg-muted"
          >
            <FileText className="h-6 w-6 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{attachment.name}</span>
              <span className="block text-xs text-muted-foreground">{sizeLabel(attachment.size)}</span>
            </span>
            <Download className="h-4 w-4 shrink-0 text-muted-foreground" />
          </a>
        )
      })}
    </div>
  )
}
