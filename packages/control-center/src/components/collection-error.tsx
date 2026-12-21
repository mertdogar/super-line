import * as React from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function CollectionError({
  children,
  onRetry,
}: {
  children: React.ReactNode
  onRetry: () => void
}): React.JSX.Element {
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs">
      <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />
      <p className="min-w-0 flex-1 break-words">{children}</p>
      <Button size="xs" variant="ghost" onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}
