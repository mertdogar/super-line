import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * A value with a bar beside it: the bar is its share of the largest value in view, red when `alarm` says why.
 * In a container narrower than `6xl` only the value is left, and it turns red instead.
 */
export function MiniBar({
  fraction,
  label,
  alarm,
}: {
  fraction: number
  label: string
  alarm?: string
}): React.JSX.Element {
  return (
    <span className="flex items-center justify-end gap-2" title={alarm}>
      <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary @max-6xl:hidden">
        <span
          className={cn('block h-full rounded-full', alarm ? 'bg-destructive' : 'bg-muted-foreground')}
          style={{ width: `${fraction * 100}%` }}
        />
      </span>
      <span className={cn('shrink-0 text-right tabular-nums', alarm && '@max-6xl:text-destructive')}>{label}</span>
    </span>
  )
}
