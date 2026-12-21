import * as React from 'react'
import { cn } from '@/lib/utils'

/** A slim full-width notice above a view: what happened, then its actions. */
export function Banner({
  tone = 'error',
  icon: Icon,
  children,
  actions,
}: {
  tone?: 'error' | 'neutral'
  icon: React.ComponentType<{ className?: string }>
  children: React.ReactNode
  actions?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-2 border-b px-4 py-1.5 text-xs',
        tone === 'error' ? 'border-destructive/30 bg-destructive/10' : 'bg-muted/60',
      )}
    >
      <Icon className={cn('h-3.5 w-3.5 shrink-0', tone === 'error' ? 'text-destructive' : 'text-muted-foreground')} />
      <p className="min-w-0 flex-1">{children}</p>
      {actions}
    </div>
  )
}
