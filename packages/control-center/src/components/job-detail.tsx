import * as React from 'react'
import type { QueueJob } from '@super-line/plugin-queue'
import { formatDuration, formatSpan } from '@/lib/events'
import { formatFullTimestamp, formatTimestamp, jobDurationMs, jobState, maskJob, shortJobId } from '@/lib/queue'
import { DetailPanel } from '@/components/detail-panel'
import { JobStateLabel } from '@/components/job-state'
import { Json } from '@/components/json-view'
import { RouteLink } from '@/components/route-link'
import { SecretNotice } from '@/components/secret-notice'
import { Button } from '@/components/ui/button'
import { useReveal } from '@/hooks/use-reveal'
import { routeTo } from '@/lib/navigation'
import { cn } from '@/lib/utils'

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mt-4">
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</div>
      {children}
    </div>
  )
}

function Fact({ name, children }: { name: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}

function Timestamp({ at, now }: { at: number; now: number }): React.JSX.Element {
  return (
    <span title={formatFullTimestamp(at)}>
      {formatTimestamp(at, now)}
      {at <= now ? <span className="text-muted-foreground"> · {formatDuration(at, now)} ago</span> : null}
    </span>
  )
}

/** The panel for a job id, with or without the job: a link can outlive the job it points to. */
export function JobPanel({
  id,
  onClose,
  children,
}: {
  id: string
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <DetailPanel label={`Job ${shortJobId(id)}`} onClose={onClose}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-semibold" title={id}>
          Job {shortJobId(id)}
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {children}
    </DetailPanel>
  )
}

export function JobDetail({
  job,
  now,
  onClose,
}: {
  job: QueueJob
  now: number
  onClose: () => void
}): React.JSX.Element {
  const duration = jobDurationMs(job, now)
  const { revealed, toggleRevealed } = useReveal(job.id)
  const maskedJob = maskJob(job)
  const { input, result, lastError, cancelReason } = revealed ? job : maskedJob
  return (
    <JobPanel id={job.id} onClose={onClose}>
      <JobStateLabel state={jobState(job)} />

      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs tabular-nums">
        <Fact name="id">
          <span className="break-all font-mono">{job.id}</span>
        </Fact>
        <Fact name="queue">
          <span className="font-mono">{job.queue}</span>
        </Fact>
        {job.nodeKey || job.nodeId ? (
          <Fact name="node">
            <span className="font-mono">{job.nodeKey ?? job.nodeId}</span>
          </Fact>
        ) : null}
        <Fact name="attempts">
          {job.attempt} of {job.maxAttempts}
        </Fact>
        {job.priority !== 0 ? <Fact name="priority">{job.priority}</Fact> : null}
        <Fact name="created">
          <Timestamp at={job.createdAt} now={now} />
        </Fact>
        {job.status === 'queued' ? (
          <Fact name="runs from">
            <Timestamp at={job.availableAt} now={now} />
          </Fact>
        ) : null}
        {job.startedAt ? (
          <Fact name="first start">
            <Timestamp at={job.startedAt} now={now} />
          </Fact>
        ) : null}
        {job.finishedAt ? (
          <Fact name="finished">
            <Timestamp at={job.finishedAt} now={now} />
          </Fact>
        ) : null}
        {duration !== undefined ? <Fact name="duration">{formatSpan(duration)}</Fact> : null}
        {job.scheduleId ? (
          <Fact name="schedule">
            <span className="break-all font-mono">{job.scheduleId}</span>
          </Fact>
        ) : null}
        {job.retryOf ? (
          <Fact name="retry of">
            <RouteLink to={routeTo.queueJob(job.retryOf)} className="break-all font-mono">
              {job.retryOf}
            </RouteLink>
          </Fact>
        ) : null}
        {job.cancelRequestedAt ? (
          <Fact name="cancel requested">
            <Timestamp at={job.cancelRequestedAt} now={now} />
            {cancelReason ? ` · ${cancelReason}` : null}
          </Fact>
        ) : null}
      </dl>

      {maskedJob.masked.length > 0 ? (
        <div className="mt-4">
          <SecretNotice
            names={maskedJob.masked}
            note={
              maskedJob.isRepeatedInText
                ? 'It does not change the error message or cancel reason, which repeats a masked value.'
                : undefined
            }
            revealed={revealed}
            onToggle={toggleRevealed}
          />
        </div>
      ) : null}
      {lastError ? (
        <Section title={job.status === 'failed' ? 'error' : 'last error'}>
          <div
            className={cn(
              'rounded-md border p-3 text-xs',
              job.status === 'failed' && 'border-destructive/30 bg-destructive/10',
            )}
          >
            <p className="break-words font-mono">
              {lastError.name}: {lastError.message}
            </p>
            <p className="mt-1 text-muted-foreground">
              attempt {lastError.attempt}
              {lastError.code ? ` · ${lastError.code}` : ''} · <Timestamp at={lastError.at} now={now} />
            </p>
          </div>
        </Section>
      ) : null}
      <Section title="input">
        {input === undefined ? (
          <p className="text-xs text-muted-foreground">No input.</p>
        ) : (
          <Json data={input} className="max-h-96" />
        )}
      </Section>
      {result !== undefined ? (
        <Section title="result">
          <Json data={result} className="max-h-96" />
        </Section>
      ) : null}
    </JobPanel>
  )
}
