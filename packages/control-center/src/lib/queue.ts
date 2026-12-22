import type { InspectedContract } from '@super-line/core'
import type { QueueJob, QueueSlot } from '@super-line/plugin-queue'
import { hideValues, maskSecrets } from './collection-fields'
import { formatList, parseList, type RouteParams, type RouteParamsPatch } from './navigation'

export const QUEUE_PLUGIN = 'queue'
export const QUEUE_JOBS_COLLECTION = 'queueJobs'
export const QUEUE_SCHEDULES_COLLECTION = 'queueSchedules'
export const QUEUE_SLOTS_COLLECTION = 'queueSlots'

/**
 * Whether this server has the queue plugin active.
 * Both the runtime component and the expected collections must be present.
 */
export function queueLensActive(contract: InspectedContract | null): boolean {
  const queue = contract?.plugins?.find((p) => p.name === QUEUE_PLUGIN)
  return !!queue?.runtime && !!queue.contract?.collections.includes(QUEUE_JOBS_COLLECTION)
}

/** What a job row reads as: its `status`, with a queued job waiting for another attempt told apart. */
export type JobState = QueueJob['status'] | 'retrying'

export const JOB_STATE_LABELS: Record<JobState, string> = {
  queued: 'Queued',
  retrying: 'Retrying',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

/** `lastError` survives a successful retry, so it never decides the state of a job that is not queued. */
export function jobState(job: QueueJob): JobState {
  return job.status === 'queued' && job.attempt > 0 && job.lastError ? 'retrying' : job.status
}

/** From the first start to the finish (or to `now` while running); a retried job includes its waits. */
export function jobDurationMs(job: QueueJob, now: number): number | undefined {
  if (job.startedAt === undefined) return undefined
  if (job.status === 'running') return Math.max(0, now - job.startedAt)
  return job.finishedAt === undefined ? undefined : job.finishedAt - job.startedAt
}

export interface JobSummary {
  running: number
  failed: number
  /** Completed + failed: the only jobs a failure rate can be about. */
  finished: number
  failedPercent?: number
}

export function summarizeJobs(jobs: readonly QueueJob[]): JobSummary {
  let running = 0
  let failed = 0
  let completed = 0
  for (const job of jobs) {
    if (job.status === 'running') running++
    else if (job.status === 'failed') failed++
    else if (job.status === 'completed') completed++
  }
  const finished = completed + failed
  return { running, failed, finished, failedPercent: finished ? Math.round((failed / finished) * 100) : undefined }
}

export interface JobFilters {
  text: string
  queues: Set<string>
  states: Set<JobState>
  /** Only jobs created in this trailing window (null = all). */
  windowMs: number | null
}

export const JOB_TIME_WINDOWS: { label: string; ms: number | null }[] = [
  { label: '5m', ms: 300_000 },
  { label: '1h', ms: 3_600_000 },
  { label: '24h', ms: 86_400_000 },
  { label: 'All', ms: null },
]

export function emptyJobFilters(): JobFilters {
  return { text: '', queues: new Set(), states: new Set(), windowMs: null }
}

/** The filters as params of the Queues route. An unset filter clears its param. */
export function jobFilterParams({ text, queues, states, windowMs }: JobFilters): RouteParamsPatch {
  return {
    text,
    queues: formatList(queues),
    states: formatList(states),
    window: windowMs === null ? undefined : JOB_TIME_WINDOWS.find(({ ms }) => ms === windowMs)?.label,
  }
}

export function jobFiltersFromParams(params: RouteParams): JobFilters {
  return {
    text: params.text ?? '',
    queues: new Set(parseList(params.queues)),
    states: new Set(parseList(params.states).filter((state): state is JobState => Object.hasOwn(JOB_STATE_LABELS, state))),
    windowMs: JOB_TIME_WINDOWS.find(({ label }) => label === params.window)?.ms ?? null,
  }
}

export function jobFiltersActive(filters: JobFilters): boolean {
  return filters.text !== '' || filters.queues.size > 0 || filters.states.size > 0 || filters.windowMs !== null
}

export function matchesJobFilters(job: QueueJob, filters: JobFilters, now: number): boolean {
  if (filters.queues.size > 0 && !filters.queues.has(job.queue)) return false
  if (filters.states.size > 0 && !filters.states.has(jobState(job))) return false
  if (filters.windowMs !== null && job.createdAt < now - filters.windowMs) return false
  if (!filters.text) return true
  return `${job.id} ${job.queue} ${inputText(job)} ${maskJob(job).lastError?.message ?? ''}`
    .toLowerCase()
    .includes(filters.text.toLowerCase())
}

/** What a job was given and what came of it: the parts that can hold a secret. */
type JobContent = Pick<QueueJob, 'input' | 'result' | 'lastError' | 'cancelReason'>

export interface MaskedJob extends JobContent {
  /** The names of the fields that were masked. */
  masked: string[]
  /** The error message or the cancel reason repeats a masked value. */
  isRepeatedInText: boolean
}

const maskedJobs = new WeakMap<QueueJob, MaskedJob>()

/** Cached, because the list masks every job and a changed job arrives as a new object. */
export function maskJob(job: QueueJob): MaskedJob {
  const known = maskedJobs.get(job)
  if (known) return known
  const { input, result, lastError, cancelReason } = job
  const { row, masked, hidden } = maskSecrets({ input, result, lastError })
  const content = { ...row, cancelReason: cancelReason && hideValues(cancelReason, hidden) } as JobContent
  const maskedJob = {
    ...content,
    masked,
    isRepeatedInText:
      content.lastError?.message !== lastError?.message || content.cancelReason !== cancelReason,
  }
  maskedJobs.set(job, maskedJob)
  return maskedJob
}

const inputTexts = new WeakMap<QueueJob, string>()

function inputText(job: QueueJob): string {
  let text = inputTexts.get(job)
  if (text === undefined) {
    text = JSON.stringify(maskJob(job).input) ?? ''
    inputTexts.set(job, text)
  }
  return text
}

const PREVIEW_LENGTH = 200

/** The masked job input on one line, cut to what a table cell can show. */
export function inputPreview(job: QueueJob): string {
  return inputText(job).slice(0, PREVIEW_LENGTH)
}

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi

/** Cuts UUIDs to 8 characters. A scheduled job's id is `<schedule id>:<minute>`, so the rest must survive. */
export function shortJobId(id: string): string {
  return id.replace(UUID, (uuid) => uuid.slice(0, 8))
}

export interface SlotUsage {
  queue: string
  used: number
  total: number
}

/** Concurrency slots held by a run, per queue. */
export function slotUsage(slots: readonly QueueSlot[]): SlotUsage[] {
  const usageByQueue = new Map<string, SlotUsage>()
  for (const slot of slots) {
    const usage = usageByQueue.get(slot.queue) ?? { queue: slot.queue, used: 0, total: 0 }
    usage.total++
    if (slot.runId) usage.used++
    usageByQueue.set(slot.queue, usage)
  }
  return [...usageByQueue.values()].sort((a, b) => a.queue.localeCompare(b.queue))
}

/** Clock time, with the date in front when the instant is not on the same day as `now`. */
export function formatTimestamp(ms: number, now: number): string {
  const date = new Date(ms)
  const today = new Date(now)
  const time = date.toLocaleTimeString()
  if (date.toDateString() === today.toDateString()) return time
  const year = date.getFullYear() === today.getFullYear() ? undefined : 'numeric'
  return `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year })} ${time}`
}

/** The unabbreviated instant, for tooltips. */
export function formatFullTimestamp(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' })
}
