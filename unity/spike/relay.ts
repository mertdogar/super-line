// Spike: the real SFU server half, reachable over plain HTTP so a Unity client can run the client half.
//   REALTIME_SFU_APP_ID=… REALTIME_SFU_BEARER_TOKEN=… pnpm exec tsx ../../unity/spike/relay.ts   (from packages/multiplayer-cloudflare)
// POST /open → { id }; POST /signal/<id> with a ClientSignal → its ServerSignal; GET /stats.
// Once up it sends `frame:<n>:<ms>` at 20 Hz, echoes `ping:…` as `pong:…`, and sends one 16 KiB and one 60 KiB frame.

import { createServer } from 'node:http'
import { cloudflareFastPath } from '../../packages/multiplayer-cloudflare/src/index.js'

const appId = process.env.REALTIME_SFU_APP_ID
const token = process.env.REALTIME_SFU_BEARER_TOKEN
if (!appId || !token) throw new Error('Set REALTIME_SFU_APP_ID and REALTIME_SFU_BEARER_TOKEN')

const fast = cloudflareFastPath({ appId, token })
const text = new TextEncoder()
const decode = new TextDecoder()
type Link = ReturnType<typeof fast.accept>
const links = new Map<string, { link: Link; received: number; pings: number; down: boolean; sent: number }>()

const body = (req: import('node:http').IncomingMessage): Promise<unknown> =>
  new Promise((resolve, reject) => {
    let s = ''
    req.on('data', (c) => (s += c))
    req.on('end', () => resolve(s ? JSON.parse(s) : undefined))
    req.on('error', reject)
  })

createServer(async (req, res) => {
  const reply = (code: number, v: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify(v))
  }
  try {
    if (req.method === 'POST' && req.url === '/open') {
      const id = crypto.randomUUID()
      const entry = { link: undefined as unknown as Link, received: 0, pings: 0, down: false, sent: 0 }
      entry.link = fast.accept(
        { world: 'spike', player: id, connId: id },
        {
          message(data) {
            entry.received++
            const s = decode.decode(data)
            if (s.startsWith('ping:')) {
              entry.pings++
              entry.link.send(text.encode('pong:' + s.slice(5)))
            } else if (entry.received <= 3) console.log(`[${id.slice(0, 8)}] from client:`, s.slice(0, 60))
          },
          down() {
            entry.down = true
            console.log(`[${id.slice(0, 8)}] down`)
          },
        },
      )
      links.set(id, entry)
      const t0 = Date.now()
      let n = 0
      let big = false
      const timer = setInterval(() => {
        if (entry.down) return clearInterval(timer)
        if (entry.link.maxBytes === undefined) return
        entry.link.send(text.encode(`frame:${n++}:${Date.now() - t0}`))
        entry.sent++
        if (!big && n > 40) {
          big = true
          console.log(`[${id.slice(0, 8)}] link maxBytes`, entry.link.maxBytes)
          for (const size of [16_384, 61_440]) entry.link.send(text.encode(`big:${size}:`.padEnd(size, 'x')))
        }
      }, 50)
      return reply(200, { id })
    }
    const m = /^\/signal\/(.+)$/.exec(req.url ?? '')
    if (req.method === 'POST' && m) {
      const entry = links.get(m[1]!)
      if (!entry) return reply(404, { error: 'no such link' })
      const payload = await body(req)
      console.log(`[${m[1]!.slice(0, 8)}] signal`, (payload as { t: string }).t)
      return reply(200, await entry.link.signal(payload))
    }
    if (req.url === '/stats')
      return reply(200, [...links].map(([id, e]) => ({ id, received: e.received, pings: e.pings, sent: e.sent, down: e.down })))
    reply(404, { error: 'not found' })
  } catch (e) {
    console.error(e)
    reply(500, { error: String(e) })
  }
}).listen(8790, () => console.log('relay on http://localhost:8790'))
