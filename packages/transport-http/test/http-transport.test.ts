import http, { type IncomingMessage } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { SuperLineError, type AuthOutcome, type Handshake, type RawConn } from '@super-line/core'
import { httpServerTransport, httpClientTransport } from '../src/index.js'
import { unhandledDuring } from '../../core/test/unhandled.js'
import { tick, waitForWith } from '../../core/test/wait.js'

const waitFor = waitForWith(3000)

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

interface Accepted {
  raw: RawConn
  auth: AuthOutcome
  messages: Uint8Array[]
  closes: number[]
}

async function listen(
  authenticate: (h: Handshake) => Promise<AuthOutcome>,
  opts: { maxBodyBytes?: number; sessionTimeout?: number; cors?: { origin?: string } } = {},
) {
  const accepted: Accepted[] = []
  const server = http.createServer()
  const transport = httpServerTransport({ server, ...opts })
  transport.start({
    authenticate,
    onConnection(raw, auth) {
      const rec: Accepted = { raw, auth, messages: [], closes: [] }
      raw.onMessage((b) => rec.messages.push(b))
      raw.onClose((code) => rec.closes.push(code))
      accepted.push(rec)
    },
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  cleanups.push(async () => {
    await transport.stop()
    await new Promise<void>((r) => server.close(() => r()))
  })
  return { url: `http://127.0.0.1:${port}`, transport, accepted }
}

const ok = async (): Promise<AuthOutcome> => ({ role: 'user', ctx: {} })

describe('http transport — server endpoints', () => {
  it('passes a Handshake (transport + query) to authenticate', async () => {
    let seen: Handshake | undefined
    const { url } = await listen(async (h) => {
      seen = h
      return { role: 'user', ctx: {} }
    })
    await fetch(`${url}/superline/handshake?role=user&token=abc`)
    expect(seen?.transport).toBe('longpoll')
    expect(seen?.query).toMatchObject({ role: 'user', token: 'abc' })
  })

  it('rejects the SSE handshake with 401 when authenticate throws (no session)', async () => {
    const { url, accepted } = await listen(async () => {
      throw new Error('denied')
    })
    const res = await fetch(`${url}/superline/sse?role=user`)
    expect(res.status).toBe(401)
    await res.text()
    expect(accepted).toHaveLength(0)
  })

  it('rejects the long-poll handshake with 401 when authenticate throws', async () => {
    const { url, accepted } = await listen(async () => {
      throw new Error('denied')
    })
    const res = await fetch(`${url}/superline/handshake?role=user`)
    expect(res.status).toBe(401)
    expect(accepted).toHaveLength(0)
  })

  it('returns 410 for /send and /poll to an unknown sid', async () => {
    const { url } = await listen(ok)
    const send = await fetch(`${url}/superline/send?sid=nope`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ frames: [] }),
    })
    expect(send.status).toBe(410)
    const poll = await fetch(`${url}/superline/poll?sid=nope`)
    expect(poll.status).toBe(410)
  })

  it('returns 413 for an oversize POST body', async () => {
    const { url } = await listen(ok, { maxBodyBytes: 16 })
    const { sid } = (await (await fetch(`${url}/superline/handshake?role=user`)).json()) as { sid: string }
    const res = await fetch(`${url}/superline/send?sid=${sid}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ frames: ['x'.repeat(1000)] }),
    })
    expect(res.status).toBe(413)
  })

  it('does not touch responses for paths outside basePath (pass-through)', async () => {
    const accepted: Accepted[] = []
    const server = http.createServer((_req, res) => {
      res.writeHead(200)
      res.end('from-user-handler')
    })
    const transport = httpServerTransport({ server })
    transport.start({ authenticate: ok, onConnection: (raw, auth) => accepted.push({ raw, auth, messages: [], closes: [] }) })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address() as AddressInfo
    cleanups.push(async () => {
      await transport.stop()
      await new Promise<void>((r) => server.close(() => r()))
    })
    const res = await fetch(`http://127.0.0.1:${port}/unrelated`)
    expect(await res.text()).toBe('from-user-handler')
    // a sibling path that merely shares the basePath PREFIX is NOT ours — must pass through, not 404/crash
    const sibling = await fetch(`http://127.0.0.1:${port}/superline-admin/dashboard`)
    expect(await sibling.text()).toBe('from-user-handler')
  })
})

describe('http transport — lifecycle', () => {
  it('server close() fires onClose(1000); terminate() fires 1006', async () => {
    const { url, accepted } = await listen(ok)
    await fetch(`${url}/superline/handshake?role=user`)
    await fetch(`${url}/superline/handshake?role=user`)
    await waitFor(() => accepted.length === 2)
    accepted[0]!.raw.close()
    accepted[1]!.raw.terminate()
    expect(accepted[0]!.closes).toEqual([1000])
    expect(accepted[1]!.closes).toEqual([1006])
    expect(accepted[0]!.raw.writable).toBe(false)
  })

  it('answers 410 with the code and reason once the server closed the session', async () => {
    const { url, accepted } = await listen(ok)
    const { sid } = (await (await fetch(`${url}/superline/handshake`)).json()) as { sid: string }
    accepted[0]!.raw.send('last words')
    accepted[0]!.raw.close(4409, 'moved')
    const poll = await fetch(`${url}/superline/poll?sid=${sid}`)
    expect(await poll.json()).toEqual({ frames: [btoa('last words')] })
    const send = { method: 'POST', body: JSON.stringify({ frames: [] }) }
    for (const res of [await fetch(`${url}/superline/poll?sid=${sid}`), await fetch(`${url}/superline/send?sid=${sid}`, send)]) {
      expect(res.status).toBe(410)
      expect(await res.json()).toEqual({ code: 4409, reason: 'moved' })
    }
  })

  it('forgets a closed session after sessionTimeout', async () => {
    const { url, accepted } = await listen(ok, { sessionTimeout: 1 })
    const { sid } = (await (await fetch(`${url}/superline/handshake`)).json()) as { sid: string }
    accepted[0]!.raw.close(4409, 'moved')
    const answer = async (): Promise<string> =>
      (await fetch(`${url}/superline/send?sid=${sid}`, { method: 'POST', body: '{"frames":[]}' })).text()
    expect(JSON.parse(await answer())).toEqual({ code: 4409, reason: 'moved' })
    await waitFor(async () => (await answer()) === '')
  })

  it('lets a cross-origin client read a refusal and a closed session', async () => {
    const { url } = await listen(
      async () => {
        throw new SuperLineError('UNAUTHORIZED', 'token revoked')
      },
      { cors: { origin: 'https://app.example' } },
    )
    const refusal = await fetch(`${url}/superline/handshake`)
    expect(refusal.status).toBe(401)
    expect(refusal.headers.get('access-control-allow-origin')).toBe('https://app.example')
    expect(await refusal.json()).toEqual({ code: 4401, reason: 'token revoked' })
    const gone = await fetch(`${url}/superline/poll?sid=nope`)
    expect(gone.status).toBe(410)
    expect(gone.headers.get('access-control-allow-origin')).toBe('https://app.example')
    await gone.text()
  })

  it('server.stop() closes live sessions with 1006', async () => {
    const { url, transport, accepted } = await listen(ok)
    await fetch(`${url}/superline/handshake?role=user`)
    await waitFor(() => accepted.length === 1)
    await transport.stop()
    expect(accepted[0]!.closes).toEqual([1006])
  })

  it('client close() fires client onClose(1000) and tells the server (long-poll)', async () => {
    const { url, accepted } = await listen(ok)
    const events = { opened: false, closes: [] as number[] }
    const raw = httpClientTransport({ url, mode: 'longpoll' }).connect(
      { role: 'user' },
      {
        onOpen: () => (events.opened = true),
        onMessage: () => {},
        onClose: (c) => events.closes.push(c),
        onDrain: () => {},
      },
    )
    cleanups.unshift(() => raw.close())
    await waitFor(() => events.opened && accepted.length === 1)
    raw.close()
    await waitFor(() => events.closes.length === 1)
    expect(events.closes).toEqual([1000])
    await waitFor(() => accepted[0]!.closes.length === 1)
    expect(accepted[0]!.closes).toEqual([1000])
  })
})

describe('http transport — a client that leaves while authenticate is pending', () => {
  it.each(['sse', 'handshake'])('never becomes a connection (%s)', async (endpoint) => {
    let request: IncomingMessage | undefined
    let finishAuthenticating = (): void => {}
    const { url, accepted } = await listen(async (handshake) => {
      request = handshake.raw as IncomingMessage
      await new Promise<void>((resolve) => (finishAuthenticating = resolve))
      return { role: 'user', ctx: {} }
    })
    const leaving = new AbortController()
    const response = fetch(`${url}/superline/${endpoint}`, { signal: leaving.signal }).catch(() => undefined)
    await waitFor(() => request !== undefined)
    const gone = new Promise((resolve) => request!.socket.once('close', resolve))
    leaving.abort()
    await Promise.all([response, gone])

    finishAuthenticating()
    await tick(50)
    expect(accepted).toHaveLength(0)
  })
})

describe('http transport — hostile requests', () => {
  it.each(['null', '{}', '{"frames":null}', '{"frames":1}', '{"frames":[1]}', '{"frames":[{"length":1e9}]}', '{'])(
    'answers 400 to a /send body of %s and keeps the session',
    async (body) => {
      const { url, accepted } = await listen(ok)
      const { sid } = (await (await fetch(`${url}/superline/handshake`)).json()) as { sid: string }
      let status = 0
      const unhandled = await unhandledDuring(async () => {
        status = (await fetch(`${url}/superline/send?sid=${sid}`, { method: 'POST', body })).status
      })
      expect(unhandled).toEqual([])
      expect(status).toBe(400)

      await fetch(`${url}/superline/send?sid=${sid}`, { method: 'POST', body: JSON.stringify({ frames: [btoa('hi')] }) })
      await waitFor(() => accepted[0]!.messages.length === 1)
    },
  )

  it('leaves a request whose target is not a URL to other handlers', async () => {
    const { url } = await listen(ok)
    const unhandled = await unhandledDuring(async () => {
      const socket = connect(Number(new URL(url).port), '127.0.0.1')
      socket.write('GET // HTTP/1.1\r\nHost: x\r\n\r\n')
      await tick(100)
      socket.destroy()
    })
    expect(unhandled).toEqual([])
  })
})
