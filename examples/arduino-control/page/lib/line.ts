import { createSuperLineClient } from '@super-line/client'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { toast } from 'sonner'
import { contract } from '../../src/contract'

export type Status = 'connecting' | 'connected' | 'reconnecting'

// The session cookie travels with the socket's upgrade request, so the client carries no credential of its own.
// `onRefused` runs when the server no longer accepts the session.
export function connect(onStatus: (status: Status) => void, onRefused: () => void) {
  return createSuperLineClient(contract, {
    transport: webSocketClientTransport({ url: `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws` }),
    role: 'sender',
    keepalive: 30_000,
    onConnect: () => onStatus('connected'),
    onReconnect: () => onStatus('connected'),
    onDisconnect: (code) => (code === 4401 ? onRefused() : onStatus('reconnecting')),
  })
}

export type Line = ReturnType<typeof connect>

export const boards = (n: number) => `${n} board${n === 1 ? '' : 's'}`

// Says where something went. Nothing is kept for a board that is offline, so that case is a warning.
export function delivered(what: string, devices: number) {
  if (devices === 0) toast.warning(`No board is online, so the ${what} went nowhere.`)
  else toast.success(`The ${what} reached ${boards(devices)}.`)
}

export const failed = (error: Error) => void toast.error(error.message)

export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
