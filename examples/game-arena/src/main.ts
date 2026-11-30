import { createSuperLineClient } from '@super-line/client'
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

const WORLD = new URLSearchParams(location.search).get('world') || 'lobby'
const OPERATOR_KEY = new URLSearchParams(location.search).get('operator')
setNetSim(netSimFromQuery(location.search))
const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?world=${encodeURIComponent(WORLD)}`

// Per tab, so two tabs can be two players; a reload keeps the tab's session and so its seat.
const storage: TokenStorage = {
  get: () => sessionStorage.getItem('game-arena.token'),
  set: (t) => (t ? sessionStorage.setItem('game-arena.token', t) : sessionStorage.removeItem('game-arena.token')),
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
const operatorPanel = $<HTMLDivElement>('operator')
const removeList = $<HTMLDivElement>('remove')
const profiler = createProfiler($<HTMLDivElement>('profiler'), getNetSim)

let bound: typeof auth.client | undefined
let listed = ''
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
  operatorPanel.hidden = status !== 'authed' || !OPERATOR_KEY
  who.textContent = displayName ?? ''
  const client = status === 'authed' ? auth.client : undefined
  if (client === bound) return
  bound = client
  listed = ''
  removeList.replaceChildren()
  mp?.close()
  mp = world = sent = undefined
  profiler.setWorld(undefined)
  if (!client) return
  const m = (mp = multiplayerClient(client, arenaContract, { clockEveryMs: 1000 }))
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
      if (reason === 'removed') say(`An operator removed you: ${detail ?? 'no reason given'}. Reload to rejoin.`)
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

function operate(run: (c: NonNullable<typeof bound>, key: string) => Promise<unknown>): void {
  if (bound && OPERATOR_KEY) run(bound, OPERATOR_KEY).catch((err: Error) => say(`Operator: ${err.message}`))
}

$('new-layout').addEventListener('click', () => operate((c, key) => c.arenaNewLayout({ key })))

function listPlayers(w: World<typeof arena>): void {
  const others = Object.entries(w.state.players).filter(([id]) => id !== w.seat)
  const names = others.map(([id, p]) => `${id}:${p.name}`).join()
  if (names === listed) return
  listed = names
  removeList.replaceChildren(
    ...others.map(([player, p]) => {
      const button = document.createElement('button')
      button.textContent = `Remove ${p.name}`
      button.addEventListener('click', () =>
        operate((c, key) => c.arenaRemove({ key, player, reason: 'removed by the operator' })),
      )
      return button
    }),
  )
}

function frame(input: Point): View | undefined {
  const w = world
  if (!w) return undefined
  if (OPERATOR_KEY) listPlayers(w)
  if (input.x !== sent?.x || input.y !== sent?.y) {
    sent = input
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

auth.subscribe(() => void bind())
void auth.ready.then(bind)
void startArena($<HTMLCanvasElement>('canvas'), $<HTMLDivElement>('tags'), frame, profiler.frame)
