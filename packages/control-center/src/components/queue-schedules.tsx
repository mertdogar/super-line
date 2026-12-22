import * as React from 'react'
import type { QueueSchedule } from '@super-line/plugin-queue'
import type { InspectorClient } from '@/lib/inspector-client'
import { useInspectorCollection } from '@/hooks/use-inspector-collection'
import { formatDuration, formatFullTimestamp, formatSpan, formatTimestamp } from '@/lib/time'
import { QUEUE_SCHEDULES_COLLECTION, shortJobId } from '@/lib/queue'
import { LoadError } from '@/components/load-error'
import { ColumnHeader, Table, TableHeader } from '@/components/ui/table'

export function QueueSchedules({ client, now }: { client: InspectorClient | null; now: number }): React.JSX.Element {
  const { rows, loading, error, retry } = useInspectorCollection<QueueSchedule>(client, QUEUE_SCHEDULES_COLLECTION)
  const schedules = React.useMemo(() => [...rows].sort((a, b) => a.nextRunAt - b.nextRunAt), [rows])

  return (
    <section aria-labelledby="queue-schedules-title" className="flex max-h-[35%] shrink-0 flex-col gap-2">
      <h2 id="queue-schedules-title" className="text-sm font-semibold tracking-tight">
        Schedules
      </h2>
      {error ? (
        <LoadError onRetry={retry}>Could not load schedules: {error}</LoadError>
      ) : loading ? (
        <p className="text-sm text-muted-foreground">Loading schedules…</p>
      ) : schedules.length === 0 ? (
        <p className="text-sm text-muted-foreground">No schedules.</p>
      ) : (
        <Table>
          <TableHeader>
            <ColumnHeader>schedule</ColumnHeader>
            <ColumnHeader>state</ColumnHeader>
            <ColumnHeader>queue</ColumnHeader>
            <ColumnHeader>cron</ColumnHeader>
            <ColumnHeader>next run</ColumnHeader>
            <ColumnHeader>last run</ColumnHeader>
          </TableHeader>
          <tbody>
            {schedules.map((schedule) => (
              <tr key={schedule.id} className="border-b text-xs text-muted-foreground last:border-0">
                <td className="px-3 py-1.5 font-mono text-foreground" title={schedule.id}>
                  {shortJobId(schedule.id)}
                </td>
                <td className="px-3 py-1.5">{schedule.enabled ? 'Enabled' : 'Paused'}</td>
                <td className="px-3 py-1.5 font-mono">{schedule.queue}</td>
                <td className="whitespace-nowrap px-3 py-1.5">
                  <span className="mr-1.5 font-mono text-foreground">{schedule.cron}</span> {schedule.timezone}
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">
                  {schedule.enabled ? (
                    <span title={formatFullTimestamp(schedule.nextRunAt)}>
                      {formatTimestamp(schedule.nextRunAt, now)} ·{' '}
                      {schedule.nextRunAt > now
                        ? `in ${formatSpan(schedule.nextRunAt - now)}`
                        : `due ${formatDuration(schedule.nextRunAt, now)} ago`}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">
                  {schedule.lastScheduledAt ? (
                    <span title={formatFullTimestamp(schedule.lastScheduledAt)}>
                      {formatTimestamp(schedule.lastScheduledAt, now)} · {formatDuration(schedule.lastScheduledAt, now)} ago
                    </span>
                  ) : (
                    'Never'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  )
}
