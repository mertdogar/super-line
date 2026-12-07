import { DurableObject } from 'cloudflare:workers'

interface Env {
  KART: DurableObjectNamespace<KartContainer>
  ASSETS: Fetcher
  REALTIME_SFU_APP_ID?: string
  REALTIME_SFU_BEARER_TOKEN?: string
}

const PORT = 8080
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000
/**
 * Every world runs in one Container, so which Container holds a world is this constant. With several instances the
 * Worker would need a record of world → instance (a Durable Object or KV) and would route `/ws?world=` by it.
 */
const INSTANCE = 'kart'

/** The Durable Object that owns the one Container: it starts it with the SFU credentials and forwards sockets to it. */
export class KartContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const container = ctx.container!
    if (container.running) void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS))
  }

  override async fetch(request: Request): Promise<Response> {
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined
    })
    await this.starting
    const url = new URL(request.url)
    url.protocol = 'http:'
    url.host = 'container'
    const forwarded = new Request(url, request)
    forwarded.headers.delete('host')
    // Returned as is, so the WebSocket upgrade passes through.
    return this.ctx.container!.getTcpPort(PORT).fetch(forwarded)
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = this.ctx.container!
    if (!container.running) {
      const env: Record<string, string> = { PORT: String(PORT) }
      // Worker secrets, read here and handed to the server process; the browser never sees them.
      if (this.env.REALTIME_SFU_APP_ID) env.REALTIME_SFU_APP_ID = this.env.REALTIME_SFU_APP_ID
      if (this.env.REALTIME_SFU_BEARER_TOKEN) env.REALTIME_SFU_BEARER_TOKEN = this.env.REALTIME_SFU_BEARER_TOKEN
      container.start({
        image: container.images.base!,
        instance: 'standard-1',
        // The SFU API and its WebRTC traffic are on the Internet.
        enableInternet: true,
        env,
      })
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS)
    const port = container.getTcpPort(PORT)
    let lastError: unknown
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await port.fetch('http://container/health', { signal: AbortSignal.timeout(1000) })
        await response.body?.cancel()
        if (response.ok) return
        lastError = new Error(`Health check returned ${response.status}`)
      } catch (error) {
        lastError = error
      }
      await scheduler.wait(200)
    }
    throw new Error(`The container did not become ready on port ${PORT}`, { cause: lastError })
  }
}

const BROTLI_TYPES: Record<string, string> = {
  '.wasm.br': 'application/wasm',
  '.js.br': 'application/javascript',
  '.data.br': 'application/octet-stream',
}

// Files in ./web are served before this runs, except /Build/*: the browser needs `Content-Encoding: br` on Unity's
// .br files, sent as stored instead of compressed a second time. Only the socket path reaches the Container.
export default {
  fetch: async (request, env) => {
    const url = new URL(request.url)
    if (url.pathname === '/ws') return env.KART.getByName(INSTANCE).fetch(request)
    if (!url.pathname.startsWith('/Build/')) return new Response('Not found', { status: 404 })
    // Without the browser's conditional headers: a 304 would revalidate a copy cached with other headers.
    const asset = await env.ASSETS.fetch(new Request(request.url))
    const type = Object.entries(BROTLI_TYPES).find(([suffix]) => url.pathname.endsWith(suffix))?.[1]
    if (!asset.ok || !type) return asset
    // Unity's loader refuses a file without its length.
    const stored = await asset.arrayBuffer()
    return new Response(stored, {
      headers: { 'content-type': type, 'content-encoding': 'br', 'content-length': String(stored.byteLength) },
      encodeBody: 'manual',
    })
  },
} satisfies ExportedHandler<Env>
