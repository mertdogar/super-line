import { createSuperLineClient } from '@super-line/client'
import { cloudflareFastPathClient } from '@super-line/multiplayer-cloudflare/client'
import { authClient } from '@super-line/plugin-auth/client'
import type { TokenStorage } from '@super-line/plugin-auth/client'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import type { MultiplayerClient, World } from '@super-line/plugin-multiplayer/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { arenaContract, contract } from './contract.js'
import { delayedTransport, getNetSim, netSimFromQuery, onNetSim, PRESETS, setNetSim } from './netsim.js'
import { createProfiler } from './profiler.js'
import { startArena } from './scene.js'
import type { View } from './scene.js'
import type { arena, Point } from './world.js'

const query = new URLSearchParams(location.search)
const WORLD = query.get('world') || 'lobby'
// `?fast=0` keeps frames and commands on the WebSocket, for comparing the two routes on the same page.
const FAST = query.get('fast') !== '0'
setNetSim(netSimFromQuery(location.search))
const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`

// Per tab, so two tabs can be two players; a reload keeps the tab's session and so its seat.
const storage: TokenStorage = {
  get: () => sessionStorage.getItem('game-arena-fast.token'),
  set: (t) =>
    t ? sessionStorage.setItem('game-arena-fast.token', t) : sessionStorage.removeItem('game-arena-fast.token'),
}

const auth = authClient({
  authedRole: 'user',
  storage,
  connect: ({ role, params }) =>
    createSuperLineClient(contract, {
      transport: delayedTransport(webSocketClientTransport({ url }), { setting: getNetSim }),
      role: role as 'user',
      params,
      keepalive: 30_000,
    }),
})

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const authForm = $<HTMLFormElement>('auth')
const hud = $<HTMLDivElement>('hud')
const who = $<HTMLSpanElement>('who')
const notice = $<HTMLDivElement>('notice')
const formError = $<HTMLParagraphElement>('form-error')
const profiler = createProfiler($<HTMLDivElement>('profiler'), getNetSim, FAST)

const route = $<HTMLAnchorElement>('route')
const other = new URLSearchParams(location.search)
if (FAST) other.set('fast', '0')
else other.delete('fast')
route.href = `?${other}`
route.textContent = FAST ? 'WebSocket only' : 'use the fast path'

let bound: typeof auth.client | undefined
let mp: MultiplayerClient<typeof arena> | undefined
let world: World<typeof arena> | undefined
let sent: Point | undefined

function say(text: string | undefined): void {
  notice.textContent = text ?? ''
  notice.hidden = !text
}

async function bind(): Promise<void> {
  const { status, pending, displayName } = auth.state
  if (pending) return
  authForm.hidden = status === 'authed'
  hud.hidden = status !== 'authed'
  who.textContent = displayName ?? ''
  const client = status === 'authed' ? auth.client : undefined
  if (client === bound) return
  bound = client
  mp?.close()
  mp = world = sent = undefined
  profiler.setWorld(undefined)
  if (!client) return
  const m = (mp = multiplayerClient(client, arenaContract, {
    clockEveryMs: 1000,
    ...(FAST ? { fastPath: cloudflareFastPathClient() } : {}),
  }))
  try {
    const w = await m.join(WORLD)
    if (mp !== m) return
    world = w
    profiler.setWorld(w)
    say(undefined)
    w.on('closed', ({ reason, detail }) => {
      if (world === w) {
        world = undefined
        profiler.setWorld(undefined)
      }
      if (reason === 'removed') say(`You were removed: ${detail ?? 'no reason given'}. Reload to rejoin.`)
      else if (reason === 'replaced')
        say('You opened this world in another tab, which took your seat. Reload to play here.')
      else if (reason !== 'left') say(`You left the world (${reason}). Reload to rejoin.`)
    })
  } catch (err) {
    say(`Could not join: ${(err as Error).message}`)
  }
}

authForm.addEventListener('submit', (e) => {
  e.preventDefault()
  formError.textContent = ''
  const form = new FormData(authForm)
  const email = String(form.get('email'))
  const password = String(form.get('password'))
  const signUp = (e.submitter as HTMLButtonElement | null)?.name === 'signUp'
  const done = signUp
    ? auth.signUp({ email, password, displayName: String(form.get('displayName')) || email.split('@')[0]! })
    : auth.signIn({ email, password })
  done
    .then(() => {
      if (auth.state.error) formError.textContent = auth.state.error.reason
    })
    .catch((err: Error) => (formError.textContent = err.message))
})

$('sign-out').addEventListener('click', () => {
  void (async () => {
    await world?.leave()
    await auth.signOut()
  })()
})

function frame(input: Point): View | undefined {
  const w = world
  if (!w) return undefined
  if (input.x !== sent?.x || input.y !== sent?.y) {
    sent = input
    // Over the fast path this settles `{ handled: true }` once a frame shows the server took it, and never rejects
    // the command itself; on the connection it settles `applied` or `rejected`. Either way only a failure matters here.
    w.send(input).catch(() => (sent = undefined))
  }
  const players: View['players'] = []
  for (const [id, p] of Object.entries(w.state.players)) {
    const at = w.at(id)
    if (at) players.push({ id, name: p.name, x: at.x, y: at.y, me: id === w.seat })
  }
  return { players, ball: w.at('ball'), walls: w.state.walls }
}

const net = $<HTMLSelectElement>('net')
const delays = [...new Set<number>([...PRESETS, getNetSim().delayMs])].sort((a, b) => a - b)
net.replaceChildren(...delays.map((d) => new Option(`${d} ms`, String(d))))
const showNet = (): void => {
  const { delayMs, jitterMs } = getNetSim()
  net.value = String(delayMs)
  net.title = `simulated one-way delay on the WebSocket only${jitterMs ? `, plus up to ${jitterMs} ms jitter` : ''}`
}
showNet()
onNetSim(showNet)
net.addEventListener('change', () => {
  setNetSim({ ...getNetSim(), delayMs: Number(net.value) })
  const q = new URLSearchParams(location.search)
  q.set('delay', net.value)
  history.replaceState(null, '', `?${q}`)
  net.blur()
})

auth.subscribe(() => void bind())
void auth.ready.then(bind)
void startArena($<HTMLCanvasElement>('canvas'), $<HTMLDivElement>('tags'), frame, profiler.frame)
