import { describe, expect, it } from 'vitest'
import { SfuError, sessionQueue, sfuApi, type ChannelEntry } from '../src/sfu.js'

type Answer = (body: { dataChannels: (ChannelEntry | { id: number })[] }) => { status: number; json?: unknown } | 'hang'

function queue(answer: Answer, timeoutMs = 1_000) {
  const requests: unknown[][] = []
  const fetch = async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as Parameters<Answer>[0]
    requests.push(body.dataChannels)
    const a = answer(body)
    if (a === 'hang') return new Promise<Response>(() => {})
    return new Response(a.json === undefined ? '' : JSON.stringify(a.json), { status: a.status })
  }
  return { q: sessionQueue(sfuApi('app', 't', fetch, timeoutMs), 'sess'), requests }
}

const pub = (name: string): ChannelEntry => ({ location: 'local', dataChannelName: name, ordered: false, maxRetransmits: 0 })

describe('sessionQueue', () => {
  it('falls back to position only for an item no other entry matched', async () => {
    const { q } = queue(() => ({
      status: 200,
      json: {
        dataChannels: [
          { location: 'local', dataChannelName: 'f-B', id: 4 },
          { location: 'local', dataChannelName: '', errorCode: 'some_error' },
        ],
      },
    }))
    const [a, b] = await Promise.allSettled([q.open(pub('f-A')), q.open(pub('f-B'))])
    expect(a).toMatchObject({ status: 'rejected', reason: { message: expect.stringMatching(/no item/) } })
    expect(b).toEqual({ status: 'fulfilled', value: 4 })
  })

  it('retries a batch refused as a whole one entry at a time', async () => {
    const { q, requests } = queue(({ dataChannels }) => {
      if (dataChannels.length > 1) return { status: 500, json: { errorCode: 'internal_error' } }
      const e = dataChannels[0] as ChannelEntry
      if (e.dataChannelName === 'bad') return { status: 400, json: { errorCode: 'invalid_request' } }
      return { status: 200, json: { dataChannels: [{ location: 'local', dataChannelName: e.dataChannelName, id: e.dataChannelName === 'a' ? 2 : 4 }] } }
    })
    const [a, bad, b] = await Promise.allSettled([q.open(pub('a')), q.open(pub('bad')), q.open(pub('b'))])
    expect(a).toEqual({ status: 'fulfilled', value: 2 })
    expect(bad).toMatchObject({ status: 'rejected', reason: { status: 400 } })
    expect(b).toEqual({ status: 'fulfilled', value: 4 })
    expect(requests.map((r) => r.length)).toEqual([3, 1, 1, 1])
  })

  it('does not retry a batch whose outcome is unknown, and says so', async () => {
    const { q, requests } = queue(() => 'hang', 50)
    const all = await Promise.allSettled([q.open(pub('a')), q.open(pub('b'))])
    expect(requests).toHaveLength(1)
    for (const r of all) {
      expect(r.status).toBe('rejected')
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(SfuError)
      expect((r as PromiseRejectedResult).reason.unknown).toBe(true)
    }
  })

  it('resolves a close answered with close_track_error or 410 and rejects one answered with 500', async () => {
    const answers: Answer[] = [
      ({ dataChannels }) => ({
        status: 200,
        json: { dataChannels: dataChannels.map((c) => ({ ...c, errorCode: 'close_track_error', dataChannelName: '', sessionId: '' })) },
      }),
      () => ({ status: 410, json: { errorCode: 'session_error' } }),
      () => ({ status: 500, json: { errorCode: 'boom' } }),
    ]
    const results = await Promise.allSettled(answers.map((a) => queue(a).q.close(3)))
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected'])
  })
})
