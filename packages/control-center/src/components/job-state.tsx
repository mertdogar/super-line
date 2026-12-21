import * as React from 'react'
import { JOB_STATE_LABELS, type JobState } from '@/lib/queue'
import { cn } from '@/lib/utils'

const DOT_COLORS: Partial<Record<JobState, string>> = { running: 'bg-primary', failed: 'bg-destructive' }
const WORD_COLORS: Partial<Record<JobState, string>> = { running: 'text-primary', failed: 'text-destructive' }

export function JobStateLabel({ state }: { state: JobState }): React.JSX.Element {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs', WORD_COLORS[state] ?? 'text-muted-foreground')}>
      <span className={cn('h-2 w-2 shrink-0 rounded-full', DOT_COLORS[state] ?? 'bg-muted-foreground')} />
      {JOB_STATE_LABELS[state]}
    </span>
  )
}
