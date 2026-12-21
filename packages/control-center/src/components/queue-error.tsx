import * as React from 'react'
import { TriangleAlert } from 'lucide-react'

export function QueueError({
  subject,
  error,
  onRetry,
}: {
  subject: string
  error: string
  onRetry: () => void
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
    >
      <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        Could not load {subject}: {error}
      </span>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
      >
        Retry
      </button>
    </div>
  )
}
