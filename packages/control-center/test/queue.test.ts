import { describe, expect, it } from 'vitest'
import type { QueueJob } from '@super-line/plugin-queue'
import {
  emptyJobFilters,
  jobFiltersFromParams,
  jobFilterParams,
  inputPreview,
  jobDurationMs,
  jobFiltersActive,
  jobState,
  maskJob,
  matchesJobFilters,
  shortJobId,
  slotUsage,
  summarizeJobs,
} from '../src/lib/queue.js'
import { formatTimestamp } from '../src/lib/time.js'
import { MASK } from '../src/lib/secrets.js'
import { mergeParams } from '../src/lib/navigation.js'

const MINUTE = 60_000
const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime()
const lastError = { name: 'Error', message: 'worker exploded', attempt: 1, at: NOW }

function job(overrides: Partial<QueueJob> = {}): QueueJob {
  return {
    id: 'job-1',
    queue: 'report',
    status: 'queued',
    input: { label: 'weekly' },
    priority: 0,
    availableAt: NOW,
    attempt: 0,
    maxAttempts: 3,
    backoff: { type: 'fixed', delayMs: 100 },
    retention: { completedMs: null, failedMs: null, cancelledMs: null },
    revision: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

describe('jobState', () => {
  it('reports the settled status even when an earlier attempt left an error behind', () => {
    expect(jobState(job({ status: 'completed', attempt: 2, lastError }))).toBe('completed')
    expect(jobState(job({ status: 'cancelled', attempt: 1, lastError }))).toBe('cancelled')
    expect(jobState(job({ status: 'running', attempt: 2, lastError }))).toBe('running')
    expect(jobState(job({ status: 'failed', attempt: 3, lastError }))).toBe('failed')
  })

  it('reports a queued job as retrying only after an attempt failed', () => {
    expect(jobState(job())).toBe('queued')
    expect(jobState(job({ attempt: 1, lastError }))).toBe('retrying')
  })
})

describe('jobDurationMs', () => {
  it('measures a settled job from first start to finish, whatever the clock says now', () => {
    expect(jobDurationMs(job({ status: 'completed', startedAt: NOW, finishedAt: NOW + 820 }), NOW + MINUTE)).toBe(820)
  })

  it('measures a running job up to now', () => {
    expect(jobDurationMs(job({ status: 'running', startedAt: NOW }), NOW + 3000)).toBe(3000)
  })

  it('has no duration before the first start, between attempts, or when cancelled in the queue', () => {
    expect(jobDurationMs(job(), NOW)).toBeUndefined()
    expect(jobDurationMs(job({ attempt: 1, startedAt: NOW, lastError }), NOW + 1000)).toBeUndefined()
    expect(jobDurationMs(job({ status: 'cancelled', finishedAt: NOW }), NOW)).toBeUndefined()
  })
})

describe('summarizeJobs', () => {
  it('computes the failure rate over completed and failed jobs only', () => {
    const jobs = [
      job({ status: 'failed' }),
      job({ status: 'completed' }),
      job({ status: 'completed', lastError }),
      job({ status: 'completed' }),
      job({ status: 'running' }),
      job({ status: 'queued' }),
      job({ status: 'cancelled' }),
    ]
    expect(summarizeJobs(jobs)).toEqual({ running: 1, failed: 1, finished: 4, failedPercent: 25 })
  })

  it('has no failure rate until something finished', () => {
    expect(summarizeJobs([job()]).failedPercent).toBeUndefined()
  })
})

describe('matchesJobFilters', () => {
  it('filters by the state the row shows, so "Queued" excludes a retrying job', () => {
    const retrying = job({ attempt: 1, lastError })
    expect(matchesJobFilters(retrying, { ...emptyJobFilters(), states: new Set(['queued']) }, NOW)).toBe(false)
    expect(matchesJobFilters(retrying, { ...emptyJobFilters(), states: new Set(['retrying']) }, NOW)).toBe(true)
  })

  it('matches text against id, queue, input and error message, ignoring case', () => {
    const failed = job({ id: 'ABC-9', status: 'failed', lastError })
    const matches = (text: string): boolean => matchesJobFilters(failed, { ...emptyJobFilters(), text }, NOW)
    expect(['abc-9', 'REPORT', 'weekly', 'exploded'].map(matches)).toEqual([true, true, true, true])
    expect(matches('monthly')).toBe(false)
  })

  it('keeps jobs created inside the time window', () => {
    const filters = { ...emptyJobFilters(), windowMs: 5 * MINUTE }
    expect(matchesJobFilters(job({ createdAt: NOW - 4 * MINUTE }), filters, NOW)).toBe(true)
    expect(matchesJobFilters(job({ createdAt: NOW - 6 * MINUTE }), filters, NOW)).toBe(false)
  })

  it('knows when any filter is engaged', () => {
    expect(jobFiltersActive(emptyJobFilters())).toBe(false)
    expect(jobFiltersActive({ ...emptyJobFilters(), queues: new Set(['report']) })).toBe(true)
    expect(jobFiltersActive({ ...emptyJobFilters(), windowMs: MINUTE })).toBe(true)
  })
})

describe('secrets in a job', () => {
  const secretive = job({
    status: 'failed',
    input: { label: 'weekly', apiKey: 'key-4f9a2c71' },
    result: [{ accessToken: 'tok-77aa88bb' }],
    lastError: { ...lastError, message: 'key-4f9a2c71 was refused' },
    cancelReason: 'tok-77aa88bb leaked',
  })

  it('are masked in its input, result, error message and cancel reason', () => {
    expect(maskJob(secretive)).toEqual({
      input: { label: 'weekly', apiKey: MASK },
      result: [{ accessToken: MASK }],
      lastError: { ...lastError, message: `${MASK} was refused` },
      cancelReason: `${MASK} leaked`,
      masked: ['apiKey', 'accessToken'],
      isRepeatedInText: true,
    })
  })

  it('leave a job without any as it is', () => {
    const plain = job({ status: 'failed', input: ['weekly', 3], lastError })
    expect(maskJob(plain)).toEqual({ input: ['weekly', 3], lastError, masked: [], isRepeatedInText: false })
  })

  it('are read once per job, however often it renders', () => {
    expect(maskJob(secretive)).toBe(maskJob(secretive))
  })

  it('are neither previewed nor found by the text filter', () => {
    expect(inputPreview(secretive)).toBe(`{"label":"weekly","apiKey":"${MASK}"}`)
    const matches = (text: string): boolean => matchesJobFilters(secretive, { ...emptyJobFilters(), text }, NOW)
    expect(['key-4f9a2c71', '4F9A', 'tok-77aa'].map(matches)).toEqual([false, false, false])
    expect(['apikey', 'weekly', 'was refused'].map(matches)).toEqual([true, true, true])
  })
})

describe('job filters in the URL', () => {
  it('come back as they were written', () => {
    const filters = {
      text: 'weekly report',
      queues: new Set(['report', 'a,b']),
      states: new Set(['failed', 'retrying'] as const),
      windowMs: 60 * MINUTE,
    }
    const params = mergeParams({}, jobFilterParams(filters))
    expect(params.window).toBe('1h')
    expect(jobFiltersFromParams(params)).toEqual(filters)
  })

  it('leave nothing behind when no filter is set', () => {
    expect(mergeParams({}, jobFilterParams(emptyJobFilters()))).toEqual({})
    expect(jobFiltersFromParams({})).toEqual(emptyJobFilters())
  })

  it('ignore a status or a time window that does not exist', () => {
    expect(jobFiltersFromParams({ states: 'failed,exploded,toString', window: '3w' })).toEqual({
      ...emptyJobFilters(),
      states: new Set(['failed']),
    })
  })
})

describe('slotUsage', () => {
  it('counts held slots per queue', () => {
    const slot = (queue: string, index: number, runId?: string) => ({
      id: `${queue}:${index}`,
      queue,
      index,
      revision: 0,
      createdAt: NOW,
      updatedAt: NOW,
      runId,
    })
    expect(slotUsage([slot('report', 0, 'run-1'), slot('botReply', 0), slot('report', 1)])).toEqual([
      { queue: 'botReply', used: 0, total: 1 },
      { queue: 'report', used: 1, total: 2 },
    ])
  })
})

describe('compact text', () => {
  it('shortens UUIDs but keeps the part that tells scheduled runs apart', () => {
    const uuid = '3f2a91bc-1111-4222-8333-444455556666'
    expect(shortJobId(uuid)).toBe('3f2a91bc')
    expect(shortJobId(`${uuid}:2026-06-15T12:00`)).toBe('3f2a91bc:2026-06-15T12:00')
    expect(shortJobId('nightly-report')).toBe('nightly-report')
  })

  it('previews any input on one line', () => {
    expect(inputPreview(job({ input: { label: 'a' } }))).toBe('{"label":"a"}')
    expect(inputPreview(job({ input: undefined }))).toBe('')
    expect(inputPreview(job({ input: 'x'.repeat(5000) })).length).toBeLessThan(300)
  })

  it('adds the date only when the instant is not today, and the year only when it is not this year', () => {
    const time = new Date(NOW).toLocaleTimeString()
    expect(formatTimestamp(NOW, NOW)).toBe(time)
    const yesterday = formatTimestamp(NOW - 24 * 60 * MINUTE, NOW)
    expect(yesterday).toContain('14')
    expect(yesterday).toContain(time)
    expect(yesterday).not.toContain('2026')
    expect(formatTimestamp(NOW - 366 * 24 * 60 * MINUTE, NOW)).toContain('2025')
  })
})
