/** Transport (wire) helpers — the first-class wire dimension. */

/** The wire families the UI groups by (HTTP collapses its sse/longpoll sub-modes). */
export type TransportFamily = 'websocket' | 'http' | 'libp2p' | 'cloudflare' | 'loopback' | 'unknown'

/** Map a raw wire id (incl. the HTTP sub-modes) to its family. */
export function transportFamily(transport: string | undefined): TransportFamily {
  switch (transport) {
    case 'websocket':
      return 'websocket'
    case 'sse':
    case 'longpoll':
      return 'http'
    case 'libp2p':
      return 'libp2p'
    case 'cloudflare':
      return 'cloudflare'
    case 'loopback':
      return 'loopback'
    default:
      return 'unknown'
  }
}

/** A friendly label for a raw wire id, e.g. `'HTTP · SSE'`. Falls through to the raw id for unknowns. */
export function transportLabel(transport: string | undefined): string {
  switch (transport) {
    case 'websocket':
      return 'WebSocket'
    case 'sse':
      return 'HTTP · SSE'
    case 'longpoll':
      return 'HTTP · long-poll'
    case 'libp2p':
      return 'libp2p'
    case 'cloudflare':
      return 'Cloudflare'
    case 'loopback':
      return 'Loopback'
    case undefined:
      return 'unknown'
    default:
      return transport
  }
}

export const FAMILY_LABELS: Record<TransportFamily, string> = {
  websocket: 'WebSocket',
  http: 'HTTP',
  libp2p: 'libp2p',
  cloudflare: 'Cloudflare',
  loopback: 'Loopback',
  unknown: 'unknown',
}

/** Short family token for lens counts + per-node breakdown, e.g. `'ws'`, `'http'`. */
export function familyShort(family: TransportFamily): string {
  return family === 'websocket' ? 'ws' : family
}

// WebSocket is the common wire, so its dot is neutral: cyan would read as live or selected
const TRANSPORT_COLORS: Record<TransportFamily, string> = {
  websocket: 'var(--wire-websocket)',
  http: 'var(--wire-http)',
  libp2p: 'var(--wire-libp2p)',
  cloudflare: 'var(--wire-cloudflare)',
  loopback: 'var(--wire-other)',
  unknown: 'var(--wire-other)',
}

/** Stable color for a wire family. */
export function familyColor(family: TransportFamily): string {
  return TRANSPORT_COLORS[family]
}

/** Stable color for a raw wire id, keyed by family. */
export function transportColor(transport: string | undefined): string {
  return familyColor(transportFamily(transport))
}

/** Families present across the given connections, with counts, busiest first (for the lens). */
export function transportsOf(conns: { transport?: string }[]): { family: TransportFamily; count: number }[] {
  const counts = new Map<TransportFamily, number>()
  for (const c of conns) {
    const f = transportFamily(c.transport)
    counts.set(f, (counts.get(f) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([family, count]) => ({ family, count }))
    .sort((a, b) => b.count - a.count || a.family.localeCompare(b.family))
}

/** A compact per-node wire breakdown, e.g. `'3 ws / 2 http'`. Empty string for no connections. */
export function breakdownLabel(conns: { transport?: string }[]): string {
  return transportsOf(conns)
    .map(({ family, count }) => `${count} ${familyShort(family)}`)
    .join(' / ')
}
