import { createAuthClient } from 'better-auth/client'
import { createSuperLineClient } from '@super-line/client'
import type { SuperLineClient } from '@super-line/client'
import { chatClient } from '@super-line/plugin-chat/client'
import type { ChatClient } from '@super-line/plugin-chat/client'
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

const authClient = createAuthClient()

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const authForm = $<HTMLFormElement>('auth')
const hud = $<HTMLDivElement>('hud')
const who = $<HTMLSpanElement>('who')
const notice = $<HTMLDivElement>('notice')
const formError = $<HTMLParagraphElement>('form-error')
const operatorPanel = $<HTMLDivElement>('operator')
const removeList = $<HTMLDivElement>('remove')
const profiler = createProfiler($<HTMLDivElement>('profiler'), getNetSim)
const chatPanel = $<HTMLDivElement>('chat')
const chatLog = $<HTMLOListElement>('chat-log')
const chatForm = $<HTMLFormElement>('chat-form')
const chatInput = $<HTMLInputElement>('chat-input')

let client: SuperLineClient<typeof contract, 'user'> | undefined
let listed = ''
let mp: MultiplayerClient<typeof arena> | undefined
let world: World<typeof arena> | undefined
let sent: Point | undefined
let chat: ChatClient<typeof contract> | undefined
let chatChannel: string | undefined

function say(text: string | undefined): void {
  notice.textContent = text ?? ''
  notice.hidden = !text
}

function show(name: string | undefined): void {
  authForm.hidden = name !== undefined
  hud.hidden = name === undefined
  operatorPanel.hidden = name === undefined || !OPERATOR_KEY
  who.textContent = name ?? ''
}

function drop(): void {
  chat?.close()
  mp?.close()
  client?.close()
  client = mp = world = sent = chat = chatChannel = undefined
  listed = ''
  removeList.replaceChildren()
  chatPanel.hidden = true
  chatLog.replaceChildren()
  profiler.setWorld(undefined)
}

// The server makes every player a member of the world's one channel before the socket opens.
function openChat(c: NonNullable<typeof client>, userId: string): void {
  const ch = (chat = chatClient(c, { userId }))
  const channels = ch.channels()
  const bind = (): void => {
    const id = channels.rows()[0]?.id
    if (!id || chatChannel || chat !== ch) return
    chatChannel = id
    const members = ch.members(id)
    const messages = ch.messages(id, { limit: 50 })
    const render = (): void => {
      const names = new Map(members.rows().map((m) => [m.userId, m.displayName]))
      const atBottom = chatLog.scrollTop + chatLog.clientHeight >= chatLog.scrollHeight - 4
      chatLog.replaceChildren(
        ...messages.rows().map((m) => {
          const line = document.createElement('li')
          if (m.authorId === userId) line.className = 'me'
          const author = document.createElement('b')
          author.textContent = names.get(m.authorId) ?? 'someone'
          line.append(author, `: ${m.content ?? ''}`)
          return line
        }),
      )
      if (atBottom) chatLog.scrollTop = chatLog.scrollHeight
    }
    members.subscribe(render)
    messages.subscribe(render)
    chatPanel.hidden = false
    render()
  }
  channels.subscribe(bind)
}

async function connect(userId: string): Promise<void> {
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
  openChat(c, userId)
  const m = (mp = multiplayerClient(c, arenaContract, { clockEveryMs: 1000 }))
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
    if (mp === m) say(`Could not join: ${(err as Error).message}`)
  }
}

async function refresh(): Promise<void> {
  const { data } = await authClient.getSession()
  show(data?.user.name)
  if (!data) drop()
  else if (!client) await connect(data.user.id)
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

function operate(run: (c: NonNullable<typeof client>, key: string) => Promise<unknown>): void {
  if (client && OPERATOR_KEY) run(client, OPERATOR_KEY).catch((err: Error) => say(`Operator: ${err.message}`))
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

chatForm.addEventListener('submit', (e) => {
  e.preventDefault()
  const text = chatInput.value.trim()
  chatInput.value = ''
  if (!text) chatInput.blur()
  else if (chat && chatChannel) chat.send(chatChannel, text).catch((err: Error) => say(`Chat: ${err.message}`))
})
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') chatInput.blur()
})
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || chatPanel.hidden || document.activeElement instanceof HTMLInputElement) return
  e.preventDefault()
  chatInput.focus()
})

function frame(keys: Point): View | undefined {
  const w = world
  if (!w) return undefined
  // Letters typed into the chat are not movement.
  const input = document.activeElement === chatInput ? { x: 0, y: 0 } : keys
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

void refresh()
void startArena($<HTMLCanvasElement>('canvas'), $<HTMLDivElement>('tags'), frame, profiler.frame)
