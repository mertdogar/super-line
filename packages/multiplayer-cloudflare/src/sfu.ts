export type Fetch = (input: string, init: RequestInit) => Promise<Response>

/** One entry of `datachannels/new`; publishes when `location` is `local`, subscribes to `sessionId`'s when `remote`. */
export interface ChannelEntry {
  location: 'local' | 'remote'
  dataChannelName: string
  sessionId?: string
  ordered: false
  maxRetransmits: 0
  waitForAck?: true
}

interface Item {
  id?: number
  dataChannelName?: string
  sessionId?: string
  errorCode?: string
  errorDescription?: string
}

interface Reply {
  status: number
  json: Record<string, unknown> | undefined
}

export class SfuError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
    /** The call timed out or never got an answer: the SFU may have done it anyway. */
    readonly unknown = false,
  ) {
    super(message)
    this.name = 'SfuError'
  }
}

/** The Realtime SFU HTTP API: every call times out; the token goes in the header and nowhere else. */
export function sfuApi(appId: string, token: string, fetchFn: Fetch, timeoutMs: number) {
  const base = `https://rtc.live.cloudflare.com/v1/apps/${encodeURIComponent(appId)}`

  const call = async (method: 'POST' | 'PUT', path: string, body?: unknown): Promise<Reply> => {
    const what = `${method} ${path.replace(/^\/sessions\/(?!new$)[^/]+/, '/sessions/:id')}`
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort()
        reject(new SfuError(`SFU ${what} timed out after ${timeoutMs} ms`, undefined, undefined, true))
      }, timeoutMs)
    })
    try {
      const res = await Promise.race([
        fetchFn(`${base}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: abort.signal,
        }),
        late,
      ])
      const text = await Promise.race([res.text(), late])
      let json: Record<string, unknown> | undefined
      try {
        const parsed: unknown = JSON.parse(text)
        if (typeof parsed === 'object' && parsed !== null) json = parsed as Record<string, unknown>
      } catch {
        json = undefined
      }
      return { status: res.status, json }
    } catch (error) {
      if (error instanceof SfuError) throw error
      throw new SfuError(`SFU ${what} failed: ${error instanceof Error ? error.message : String(error)}`, undefined, undefined, true)
    } finally {
      clearTimeout(timer)
    }
  }

  const ok = (r: Reply, what: string): Record<string, unknown> => {
    if (r.status >= 200 && r.status < 300 && r.json && typeof r.json.errorCode !== 'string') return r.json
    const code = typeof r.json?.errorCode === 'string' ? r.json.errorCode : undefined
    throw new SfuError(`SFU ${what} returned ${r.status}${code ? ` ${code}` : ''}`, r.status, code)
  }

  const offerOf = (json: Record<string, unknown>): string => {
    const d = json.sessionDescription as { type?: unknown; sdp?: unknown } | undefined
    if (d?.type !== 'offer' || typeof d.sdp !== 'string') throw new SfuError('SFU establish returned no offer')
    return d.sdp
  }

  return {
    async newSession(): Promise<string> {
      const json = ok(await call('POST', '/sessions/new'), 'sessions/new')
      if (typeof json.sessionId !== 'string' || !/^[\w-]{1,128}$/.test(json.sessionId))
        throw new SfuError('SFU sessions/new returned no session id')
      return json.sessionId
    },
    /** The SFU's offer for a data-channel-only session (server-offer flow). */
    async establish(session: string): Promise<string> {
      const body = { dataChannel: { location: 'remote', dataChannelName: 'server-events' } }
      return offerOf(ok(await call('POST', `/sessions/${session}/datachannels/establish`, body), 'establish'))
    },
    async renegotiate(session: string, sdp: string): Promise<void> {
      ok(await call('PUT', `/sessions/${session}/renegotiate`, { sessionDescription: { type: 'answer', sdp } }), 'renegotiate')
    },
    async channels(session: string, entries: ChannelEntry[]): Promise<Item[]> {
      return itemsOf(ok(await call('POST', `/sessions/${session}/datachannels/new`, { dataChannels: entries }), 'datachannels/new'))
    },
    /** Close by id. A session whose peer connection is gone (410) has nothing left to close. */
    async close(session: string, ids: number[]): Promise<Item[] | 'gone'> {
      const r = await call('PUT', `/sessions/${session}/datachannels/close`, { dataChannels: ids.map((id) => ({ id })) })
      if (r.status === 410) return 'gone'
      return itemsOf(ok(r, 'datachannels/close'))
    },
  }
}

export type SfuApi = ReturnType<typeof sfuApi>

const itemsOf = (json: Record<string, unknown>): Item[] =>
  Array.isArray(json.dataChannels) ? (json.dataChannels as Item[]).filter((i) => typeof i === 'object' && i !== null) : []

type Kind = 'publish' | 'subscribe' | 'close'

/** Per request, the most entries the spike sent in one call without trouble. */
const LIMIT: Record<Kind, number> = { publish: 256, subscribe: 200, close: 100 }

interface Job {
  kind: Kind
  entry: ChannelEntry | number
  resolve(id: number): void
  reject(error: unknown): void
}

/**
 * Serializes one session's channel calls and batches them: everything queued while a call is in flight leaves in the
 * next one, all of one kind (a request is all-publish, all-subscribe or all-close). Each entry settles on its own
 * item, so one item's `errorCode` fails only its caller. A batch refused as a whole is retried one entry at a time,
 * unless its outcome is unknown or the session itself is gone (410, 425). A close of something already gone resolves.
 */
export function sessionQueue(api: SfuApi, session: string) {
  const waiting: Job[] = []
  let busy = false

  const matches = (job: Job, it: Item): boolean =>
    job.kind === 'close'
      ? it.id === job.entry
      : it.dataChannelName === (job.entry as ChannelEntry).dataChannelName &&
        (job.kind === 'publish' || it.sessionId === (job.entry as ChannelEntry).sessionId)

  const settle = (batch: Job[], items: Item[] | 'gone'): void => {
    if (items === 'gone') {
      for (const job of batch) job.resolve(job.entry as number)
      return
    }
    const used = new Set<Item>()
    const found = batch.map((job) => {
      const item = items.find((it) => !used.has(it) && matches(job, it))
      if (item) used.add(item)
      return item
    })
    batch.forEach((job, i) => {
      let item = found[i]
      if (!item && items.length === batch.length && !used.has(items[i]!)) {
        item = items[i]
        used.add(item!)
      }
      if (!item) return job.reject(new SfuError(`SFU ${job.kind} returned no item for this entry`))
      if (item.errorCode) {
        if (job.kind === 'close' && item.errorCode === 'close_track_error') return job.resolve(job.entry as number)
        return job.reject(new SfuError(`SFU ${job.kind}: ${item.errorCode}`, 200, item.errorCode))
      }
      if (job.kind === 'close') return job.resolve(job.entry as number)
      if (typeof item.id !== 'number' || !Number.isInteger(item.id) || item.id < 1 || item.id > 65_534)
        return job.reject(new SfuError(`SFU ${job.kind} returned no channel id`))
      job.resolve(item.id)
    })
  }

  const send = async (kind: Kind, batch: Job[]): Promise<void> =>
    settle(
      batch,
      kind === 'close'
        ? await api.close(session, batch.map((j) => j.entry as number))
        : await api.channels(session, batch.map((j) => j.entry as ChannelEntry)),
    )

  const pump = async (): Promise<void> => {
    while (waiting.length) {
      const kind = waiting[0]!.kind
      const batch: Job[] = []
      for (let i = 0; i < waiting.length && batch.length < LIMIT[kind]; ) {
        if (waiting[i]!.kind === kind) batch.push(waiting.splice(i, 1)[0]!)
        else i++
      }
      try {
        await send(kind, batch)
      } catch (error) {
        const whole = !(error instanceof SfuError) || error.unknown || error.status === 410 || error.status === 425
        if (batch.length === 1 || whole) for (const job of batch) job.reject(error)
        else
          for (const job of batch)
            await send(kind, [job]).catch((e: unknown) => job.reject(e))
      }
    }
    busy = false
  }

  const push = (kind: Kind, entry: ChannelEntry | number): Promise<number> =>
    new Promise((resolve, reject) => {
      waiting.push({ kind, entry, resolve, reject })
      if (busy) return
      busy = true
      queueMicrotask(() => void pump())
    })

  return {
    /** Resolves the channel id this session uses for the entry. */
    open: (entry: ChannelEntry): Promise<number> => push(entry.location === 'local' ? 'publish' : 'subscribe', entry),
    close: (id: number): Promise<number> => push('close', id),
  }
}

export type SessionQueue = ReturnType<typeof sessionQueue>
