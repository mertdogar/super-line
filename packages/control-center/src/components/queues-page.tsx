import * as React from 'react'
import { X } from 'lucide-react'
import type { CollectionQuery } from '@super-line/core'
import type { QueueJob, QueueSlot } from '@super-line/plugin-queue'
import type { InspectorClient } from '@/lib/inspector-client'
import { useInspectorCollection } from '@/hooks/use-inspector-collection'
import { formatSpan } from '@/lib/events'
import {
  emptyJobFilters,
  formatFullTimestamp,
  formatTimestamp,
  inputPreview,
  jobDurationMs,
  jobFiltersActive,
  jobState,
  JOB_STATE_LABELS,
  JOB_TIME_WINDOWS,
  matchesJobFilters,
  QUEUE_JOBS_COLLECTION,
  QUEUE_SLOTS_COLLECTION,
  shortJobId,
  slotUsage,
  summarizeJobs,
  type JobFilters,
  type JobState,
} from '@/lib/queue'
import { JobDetail } from '@/components/job-detail'
import { JobStateLabel } from '@/components/job-state'
import { MultiSelect, type MultiSelectGroup } from '@/components/multi-select'
import { QueueError } from '@/components/queue-error'
import { QueueSchedules } from '@/components/queue-schedules'
import { cn, plural } from '@/lib/utils'

/** Newest-N window the page holds live. Retention keeps completed jobs for a day and failures for a week, so
 * an unbounded subscription would both scan and re-sort the whole table on every change. */
const JOB_WINDOW = 500
const JOB_QUERY: CollectionQuery = { orderBy: [{ field: 'createdAt', dir: 'desc' }], limit: JOB_WINDOW }

const STATE_GROUPS: MultiSelectGroup<JobState>[] = [
  {
    label: '',
    options: (Object.keys(JOB_STATE_LABELS) as JobState[]).map((state) => ({
      value: state,
      label: JOB_STATE_LABELS[state],
    })),
  },
]

function useNow(): number {
  const [now, setNow] = React.useState(Date.now)
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** Memoized, with `now` passed to running jobs only, so the clock and each job update re-render only what moved. */
const JobRow = React.memo(function JobRow({
  job,
  today,
  now,
  selected,
  onSelect,
}: {
  job: QueueJob
  today: number
  now?: number
  selected: boolean
  onSelect: (id: string) => void
}): React.JSX.Element {
  const duration = jobDurationMs(job, now ?? today)
  return (
    <tr
      onClick={() => onSelect(job.id)}
      className={cn(
        'cursor-pointer border-b text-xs text-muted-foreground last:border-0 hover:bg-accent/40',
        selected && 'bg-accent/60',
      )}
    >
      <td className="px-3 py-1.5">
        {/* no handler of its own: Enter and Space click the button, and the click reaches the row */}
        <button
          type="button"
          aria-expanded={selected}
          title={job.id}
          className="block max-w-full truncate rounded font-mono text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {shortJobId(job.id)}
        </button>
      </td>
      <td className="px-3 py-1.5">
        <JobStateLabel state={jobState(job)} />
      </td>
      <td className="truncate px-3 py-1.5 font-mono" title={job.queue}>
        {job.queue}
      </td>
      <td className="truncate px-3 py-1.5 font-mono text-foreground">{inputPreview(job) || '—'}</td>
      <td
        className={cn('truncate px-3 py-1.5', job.status === 'failed' && 'text-destructive')}
        title={job.lastError?.message}
      >
        {job.lastError?.message ?? '—'}
      </td>
      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">
        {job.attempt} of {job.maxAttempts}
      </td>
      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">
        {duration === undefined ? '—' : formatSpan(duration)}
      </td>
      <td className="whitespace-nowrap px-3 py-1.5 tabular-nums" title={formatFullTimestamp(job.createdAt)}>
        {formatTimestamp(job.createdAt, today)}
      </td>
    </tr>
  )
})

function Count({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <span className="font-medium tabular-nums text-foreground">{children}</span>
}

function JobCounts({
  shown,
  loaded,
  filters,
}: {
  shown: QueueJob[]
  loaded: number
  filters: JobFilters
}): React.JSX.Element {
  const { running, failed, finished, failedPercent } = React.useMemo(() => summarizeJobs(shown), [shown])
  const loadedLabel = loaded >= JOB_WINDOW ? `newest ${loaded} jobs` : plural(loaded, 'job')
  return (
    <span className="flex flex-wrap gap-x-4">
      <span>
        {jobFiltersActive(filters) ? (
          <>
            <Count>{shown.length}</Count> of {loadedLabel}
          </>
        ) : (
          <Count>{loadedLabel}</Count>
        )}
      </span>
      {/* a status filter decides these numbers itself, so they would say nothing about the queue */}
      {filters.states.size === 0 ? (
        <>
          <span>
            <Count>{running}</Count> running
          </span>
          {failedPercent !== undefined ? (
            <span title="Completed and failed jobs in this list. Retention can remove completed jobs earlier than failed ones, which raises the share.">
              <Count>{failedPercent}%</Count> failed ({failed} of {finished} finished)
            </span>
          ) : null}
        </>
      ) : null}
    </span>
  )
}

export function QueuesPage({ client }: { client: InspectorClient | null }): React.JSX.Element {
  const jobs = useInspectorCollection<QueueJob>(client, QUEUE_JOBS_COLLECTION, JOB_QUERY)
  const slots = useInspectorCollection<QueueSlot>(client, QUEUE_SLOTS_COLLECTION)
  const now = useNow()
  const today = new Date(now).setHours(0, 0, 0, 0)

  const [filters, setFilters] = React.useState(emptyJobFilters)
  const patch = (changed: Partial<JobFilters>): void => setFilters((previous) => ({ ...previous, ...changed }))
  const [selectedJobId, setSelectedJobId] = React.useState<string | null>(null)
  const closeDetail = React.useCallback(() => setSelectedJobId(null), [])

  const usage = React.useMemo(() => slotUsage(slots.rows), [slots.rows])
  const queueGroups = React.useMemo<MultiSelectGroup[]>(() => {
    const names = new Set([...usage.map((slot) => slot.queue), ...jobs.rows.map((job) => job.queue), ...filters.queues])
    return [{ label: '', options: [...names].sort().map((name) => ({ value: name, label: name })) }]
  }, [usage, jobs.rows, filters.queues])

  const filterNow = filters.windowMs === null ? 0 : now
  const shownJobs = React.useMemo(
    () => jobs.rows.filter((job) => matchesJobFilters(job, filters, filterNow)),
    [jobs.rows, filters, filterNow],
  )
  const selectedJob = selectedJobId ? jobs.rows.find((job) => job.id === selectedJobId) : undefined

  return (
    <div className="flex h-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          value={filters.text}
          onChange={(event) => patch({ text: event.target.value })}
          placeholder="Filter jobs…"
          aria-label="Filter jobs"
          className="w-36 rounded-md border bg-transparent px-2 py-1 text-xs outline-none focus:ring-1 focus:ring-ring"
        />
        <MultiSelect label="Queues" groups={queueGroups} selected={filters.queues} onChange={(queues) => patch({ queues })} />
        <MultiSelect label="Statuses" groups={STATE_GROUPS} selected={filters.states} onChange={(states) => patch({ states })} />
        <div role="group" aria-label="Created in the last" className="inline-flex overflow-hidden rounded-md border text-xs">
          {JOB_TIME_WINDOWS.map((timeWindow) => (
            <button
              type="button"
              key={timeWindow.label}
              onClick={() => patch({ windowMs: timeWindow.ms })}
              aria-pressed={filters.windowMs === timeWindow.ms}
              title={timeWindow.ms === null ? 'Any creation time' : `Created in the last ${timeWindow.label}`}
              className={cn(
                'px-2 py-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                filters.windowMs === timeWindow.ms
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/40',
              )}
            >
              {timeWindow.label}
            </button>
          ))}
        </div>
        {jobFiltersActive(filters) ? (
          <button
            type="button"
            onClick={() => setFilters(emptyJobFilters())}
            className="ml-auto inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3 w-3" />
            Reset
          </button>
        ) : null}
      </div>

      {jobs.loading || jobs.error ? null : (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-xs text-muted-foreground">
          <JobCounts shown={shownJobs} loaded={jobs.rows.length} filters={filters} />
          {usage.length > 0 ? (
            <span className="flex flex-wrap gap-x-4">
              Slots in use
              {usage.map((slot) => (
                <span key={slot.queue}>
                  <span className="font-mono">{slot.queue}</span>{' '}
                  <Count>
                    {slot.used} of {slot.total}
                  </Count>
                </span>
              ))}
            </span>
          ) : null}
        </div>
      )}
      {slots.error ? <QueueError subject="slots" error={slots.error} onRetry={slots.retry} /> : null}

      <div className="flex min-h-0 flex-1 flex-col">
        {jobs.error ? (
          <QueueError subject="jobs" error={jobs.error} onRetry={jobs.retry} />
        ) : jobs.loading ? (
          <p className="text-sm text-muted-foreground">Loading jobs…</p>
        ) : jobs.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No jobs yet. A job appears here when a server enqueues one.</p>
        ) : shownJobs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No jobs match the filters.</p>
        ) : (
          <div className="min-h-0 overflow-auto rounded-md border">
            <table className="w-full min-w-6xl table-fixed border-collapse text-sm">
              <thead>
                <tr className="border-b bg-card/50 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="w-72 px-3 py-2 font-medium">job</th>
                  <th className="w-28 px-3 py-2 font-medium">status</th>
                  <th className="w-32 px-3 py-2 font-medium">queue</th>
                  <th className="px-3 py-2 font-medium">input</th>
                  <th className="px-3 py-2 font-medium">last error</th>
                  <th className="w-24 px-3 py-2 font-medium">attempts</th>
                  <th
                    className="w-24 px-3 py-2 font-medium"
                    title="First start to finish, including waits between attempts"
                  >
                    duration
                  </th>
                  <th className="w-40 px-3 py-2 font-medium">created</th>
                </tr>
              </thead>
              <tbody>
                {shownJobs.map((job) => (
                  <JobRow
                    key={job.id}
                    job={job}
                    today={today}
                    now={job.status === 'running' ? now : undefined}
                    selected={job.id === selectedJobId}
                    onSelect={setSelectedJobId}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <QueueSchedules client={client} now={now} />

      {selectedJob ? <JobDetail job={selectedJob} now={now} onClose={closeDetail} /> : null}
    </div>
  )
}
