import { createAuthClient } from 'better-auth/client'
import { createSuperLineClient } from '@super-line/client'
import { multiplayerClient } from '@super-line/plugin-multiplayer/client'
import type { MultiplayerClient, World } from '@super-line/plugin-multiplayer/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { arenaContract, contract } from './contract.js'
import { delayedTransport, getNetSim, netSimFromQuery, onNetSim, PRESETS, setNetSim } from './netsim.js'
import { createProfiler } from './profiler.js'
import { startArena } from './scene.js'
import type { View } from './scene.js'
import type { arena, Point } from './world.js'

const WORLD = new URLSearchParams(location.search).get('world') || 'lobby'
setNetSim(netSimFromQuery(location.search))
const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?world=${encodeURIComponent(WORLD)}`

const authClient = createAuthClient()

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const authForm = $<HTMLFormElement>('auth')
const hud = $<HTMLDivElement>('hud')
const who = $<HTMLSpanElement>('who')
const notice = $<HTMLDivElement>('notice')
const formError = $<HTMLParagraphElement>('form-error')
const profiler = createProfiler($<HTMLDivElement>('profiler'), getNetSim)

let client: { close(): void } | undefined
let mp: MultiplayerClient<typeof arena> | undefined
let world: World<typeof arena> | undefined
let sent: Point | undefined

function say(text: string | undefined): void {
  notice.textContent = text ?? ''
  notice.hidden = !text
}

function show(name: string | undefined): void {
  authForm.hidden = name !== undefined
  hud.hidden = name === undefined
  who.textContent = name ?? ''
}

function drop(): void {
  mp?.close()
  client?.close()
  client = mp = world = sent = undefined
  profiler.setWorld(undefined)
}

async function connect(): Promise<void> {
  const c = createSuperLineClient(contract, {
    transport: delayedTransport(webSocketClientTransport({ url }), { setting: getNetSim }),
    role: 'user',
    keepalive: 30_000,
    onDisconnect: (code) => {
      if (code !== 4401 || client !== c) return
      drop()
      show(undefined)
      say('Your session expired. Sign in again.')
    },
  })
  client = c
  const m = (mp = multiplayerClient(c, arenaContract, { clockEveryMs: 1000 }))
  try {
    const w = await m.join(WORLD)
    if (mp !== m) return
    world = w
    profiler.setWorld(w)
    say(undefined)
    w.on('closed', ({ reason }) => {
      if (world === w) {
        world = undefined
        profiler.setWorld(undefined)
      }
      if (reason === 'replaced') say('You opened this world in another tab, which took your seat. Reload to play here.')
      else if (reason !== 'left') say(`You left the world (${reason}). Reload to rejoin.`)
    })
  } catch (err) {
    if (mp === m) say(`Could not join: ${(err as Error).message}`)
  }
}

async function refresh(): Promise<void> {
  const { data } = await authClient.getSession()
  show(data?.user.name)
  if (!data) drop()
  else if (!client) await connect()
}

authForm.addEventListener('submit', (e) => {
  e.preventDefault()
  formError.textContent = ''
  const form = new FormData(authForm)
  const email = String(form.get('email'))
  const password = String(form.get('password'))
  const signUp = (e.submitter as HTMLButtonElement | null)?.name === 'signUp'
  const done = signUp
    ? authClient.signUp.email({ email, password, name: String(form.get('displayName')) || email.split('@')[0]! })
    : authClient.signIn.email({ email, password })
  done
    .then(async ({ error }) => {
      if (error) formError.textContent = error.message || error.statusText
      else await refresh()
    })
    .catch((err: Error) => (formError.textContent = err.message))
})

$('sign-out').addEventListener('click', () => {
  void (async () => {
    await world?.leave()
    drop()
    await authClient.signOut()
    await refresh()
  })()
})

function frame(input: Point): View | undefined {
  const w = world
  if (!w) return undefined
  if (input.x !== sent?.x || input.y !== sent?.y) {
    sent = input
    w.send(input).catch(() => (sent = undefined))
  }
  const players: View['players'] = []
  for (const [id, p] of Object.entries(w.state.players)) {
    const at = w.at(id)
    if (at) players.push({ id, name: p.name, x: at.x, y: at.y, me: id === w.seat })
  }
  return { players, ball: w.at('ball') }
}

const net = $<HTMLSelectElement>('net')
const delays = [...new Set<number>([...PRESETS, getNetSim().delayMs])].sort((a, b) => a - b)
net.replaceChildren(...delays.map((d) => new Option(`${d} ms`, String(d))))
const showNet = (): void => {
  const { delayMs, jitterMs } = getNetSim()
  net.value = String(delayMs)
  net.title = `simulated one-way delay${jitterMs ? `, plus up to ${jitterMs} ms jitter` : ''}`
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

void refresh()
void startArena($<HTMLCanvasElement>('canvas'), $<HTMLDivElement>('tags'), frame, profiler.frame)
