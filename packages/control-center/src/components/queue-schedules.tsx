import * as React from 'react'
import type { QueueSchedule } from '@super-line/plugin-queue'
import type { InspectorClient } from '@/lib/inspector-client'
import { useInspectorCollection } from '@/hooks/use-inspector-collection'
import { formatDuration, formatSpan } from '@/lib/events'
import { formatFullTimestamp, formatTimestamp, QUEUE_SCHEDULES_COLLECTION, shortJobId } from '@/lib/queue'
import { QueueError } from '@/components/queue-error'

export function QueueSchedules({ client, now }: { client: InspectorClient | null; now: number }): React.JSX.Element {
  const { rows, loading, error, retry } = useInspectorCollection<QueueSchedule>(client, QUEUE_SCHEDULES_COLLECTION)
  const schedules = React.useMemo(() => [...rows].sort((a, b) => a.nextRunAt - b.nextRunAt), [rows])

  return (
    <section aria-labelledby="queue-schedules-title" className="flex max-h-[35%] shrink-0 flex-col gap-2">
      <h2 id="queue-schedules-title" className="text-sm font-semibold tracking-tight">
        Schedules
      </h2>
      {error ? (
        <QueueError subject="schedules" error={error} onRetry={retry} />
      ) : loading ? (
        <p className="text-sm text-muted-foreground">Loading schedules…</p>
      ) : schedules.length === 0 ? (
        <p className="text-sm text-muted-foreground">No schedules.</p>
      ) : (
        <div className="min-h-0 overflow-auto rounded-md border">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b bg-card/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2 font-medium">schedule</th>
                <th className="px-3 py-2 font-medium">state</th>
                <th className="px-3 py-2 font-medium">queue</th>
                <th className="px-3 py-2 font-medium">cron</th>
                <th className="px-3 py-2 font-medium">next run</th>
                <th className="px-3 py-2 font-medium">last run</th>
              </tr>
            </thead>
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
          </table>
        </div>
      )}
    </section>
  )
}
