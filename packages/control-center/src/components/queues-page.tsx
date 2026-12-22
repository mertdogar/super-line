import * as React from 'react'
import { X } from 'lucide-react'
import { eq, type CollectionQuery } from '@super-line/core'
import type { QueueJob, QueueSlot } from '@super-line/plugin-queue'
import type { InspectorClient } from '@/lib/inspector-client'
import { useInspectorCollection } from '@/hooks/use-inspector-collection'
import { setRouteParams, useRoute, useTextParam } from '@/hooks/use-navigation'
import { useNow } from '@/hooks/use-now'
import { formatFullTimestamp, formatSpan, formatTimestamp } from '@/lib/time'
import {
  inputPreview,
  jobDurationMs,
  emptyJobFilters,
  jobFilterParams,
  jobFiltersActive,
  jobFiltersFromParams,
  jobState,
  JOB_STATE_LABELS,
  JOB_TIME_WINDOWS,
  maskJob,
  matchesJobFilters,
  QUEUE_JOBS_COLLECTION,
  QUEUE_SLOTS_COLLECTION,
  shortJobId,
  slotUsage,
  summarizeJobs,
  type JobFilters,
  type JobState,
} from '@/lib/queue'
import { JobDetail, JobPanel } from '@/components/job-detail'
import { JobStateLabel } from '@/components/job-state'
import { MultiSelect, type MultiSelectGroup } from '@/components/multi-select'
import { LoadError } from '@/components/load-error'
import { QueueSchedules } from '@/components/queue-schedules'
import { Button } from '@/components/ui/button'
import { ColumnHeader, RowButton, rowClick, Table, TableHeader } from '@/components/ui/table'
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

const openJob = (id: string): void => setRouteParams({ job: id }, { push: true })
const closeJob = (): void => setRouteParams({ job: undefined }, { push: true })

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
  const errorMessage = maskJob(job).lastError?.message
  return (
    <tr
      {...rowClick(() => onSelect(job.id))}
      className={cn(
        'cursor-pointer border-b text-xs text-muted-foreground last:border-0 hover:bg-accent/40',
        selected && 'bg-accent/60',
      )}
    >
      <td className="px-3 py-1.5">
        <RowButton
          aria-expanded={selected}
          title={job.id}
          onClick={() => onSelect(job.id)}
          className="block truncate font-mono text-foreground"
        >
          {shortJobId(job.id)}
        </RowButton>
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
        title={errorMessage}
      >
        {errorMessage ?? '—'}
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
  const now = useNow(1000)
  const today = new Date(now).setHours(0, 0, 0, 0)

  const { params } = useRoute()
  const [text, setText] = useTextParam('text')
  const filters = React.useMemo(() => ({ ...jobFiltersFromParams(params), text }), [params, text])
  const patch = (changed: Partial<Omit<JobFilters, 'text'>>): void => {
    const { queues, states, window } = jobFilterParams({ ...filters, ...changed })
    setRouteParams({ queues, states, window })
  }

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

  // a link can point to a job older than the loaded ones, so that job is followed on its own
  const jobId = params.job
  const listedJob = jobs.rows.find((job) => job.id === jobId)
  const linked = useInspectorCollection<QueueJob>(
    jobId && !jobs.loading && !listedJob ? client : null,
    QUEUE_JOBS_COLLECTION,
    { filter: eq('id', jobId ?? '') },
  )
  const selectedJob = listedJob ?? linked.rows.find((job) => job.id === jobId)

  return (
    // the page brings its own padding, so that the job panel reaches the edges
    <div className="-m-4 flex h-[calc(100%+2rem)]">
      <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-auto p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Filter jobs…"
            aria-label="Filter jobs"
            className="w-36 rounded-md border bg-transparent px-2 py-1 text-xs"
          />
          <MultiSelect label="Queues" groups={queueGroups} selected={filters.queues} onChange={(queues) => patch({ queues })} />
          <MultiSelect label="Statuses" groups={STATE_GROUPS} selected={filters.states} onChange={(states) => patch({ states })} />
          <div role="group" aria-label="Created in the last" className="inline-flex rounded-md border text-xs">
            {JOB_TIME_WINDOWS.map((timeWindow) => (
              <button
                type="button"
                key={timeWindow.label}
                onClick={() => patch({ windowMs: timeWindow.ms })}
                aria-pressed={filters.windowMs === timeWindow.ms}
                title={timeWindow.ms === null ? 'Any creation time' : `Created in the last ${timeWindow.label}`}
                className={cn(
                  'px-2 py-1 transition-colors first:rounded-l-md last:rounded-r-md',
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
            <Button
              size="xs"
              variant="ghost"
              className="ml-auto"
              onClick={() => {
                setText('')
                setRouteParams(jobFilterParams(emptyJobFilters()))
              }}
            >
              <X className="h-3 w-3" aria-hidden="true" />
              Reset
            </Button>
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
        {slots.error ? <LoadError onRetry={slots.retry}>Could not load slots: {slots.error}</LoadError> : null}

        <div className="flex min-h-0 flex-1 flex-col">
          {jobs.error ? (
            <LoadError onRetry={jobs.retry}>Could not load jobs: {jobs.error}</LoadError>
          ) : jobs.loading ? (
            <p className="text-sm text-muted-foreground">Loading jobs…</p>
          ) : jobs.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No jobs yet. A job appears here when a server enqueues one.</p>
          ) : shownJobs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No jobs match the filters.</p>
          ) : (
            <Table tableClassName="min-w-6xl table-fixed">
              <TableHeader>
                <ColumnHeader className="w-72">job</ColumnHeader>
                <ColumnHeader className="w-28">status</ColumnHeader>
                <ColumnHeader className="w-32">queue</ColumnHeader>
                <ColumnHeader>input</ColumnHeader>
                <ColumnHeader>last error</ColumnHeader>
                <ColumnHeader className="w-24">attempts</ColumnHeader>
                <ColumnHeader className="w-24">
                  <span title="First start to finish, including waits between attempts">duration</span>
                </ColumnHeader>
                <ColumnHeader className="w-40">created</ColumnHeader>
              </TableHeader>
              <tbody>
                {shownJobs.map((job) => (
                  <JobRow
                    key={job.id}
                    job={job}
                    today={today}
                    now={job.status === 'running' ? now : undefined}
                    selected={job.id === jobId}
                    onSelect={openJob}
                  />
                ))}
              </tbody>
            </Table>
          )}
        </div>

        <QueueSchedules client={client} now={now} />
      </div>

      {selectedJob ? (
        <JobDetail job={selectedJob} now={now} onClose={closeJob} />
      ) : jobId && !linked.loading ? (
        <JobPanel id={jobId} onClose={closeJob}>
          {linked.error ? (
            <LoadError onRetry={linked.retry}>Could not load this job: {linked.error}</LoadError>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              No job has this id. Finished jobs are removed after a while.
            </p>
          )}
        </JobPanel>
      ) : null}
    </div>
  )
}
