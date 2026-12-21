import {
  eventPayload,
  type ConnDescriptor,
  type InspectorEnvelope,
  type InspectorEvent,
  type MessageError,
  type MessageFlavor,
} from '@super-line/core'
import { MASK } from './collection-fields'
import { shortId } from './identity'
import { routeTo, type RouteTarget } from './navigation'
import {
  familyColor,
  familyShort,
  transportColor,
  transportFamily,
  transportLabel,
  type TransportFamily,
} from './transport'

/** Resolves a connId / nodeId to friendly labels, so the feed shows names not hashes. */
export interface FeedResolver {
  /** A connection the feed has seen, also after it closed. */
  conn(connId: string): ConnDescriptor | undefined
  isConnected?(connId: string): boolean
  userName?(userId: string): string | undefined
  nodeName(nodeId: string): string
  /** Wire-family breakdown of the connections currently in `room` (for broadcast attribution). */
  roomWires?(room: string): { family: TransportFamily; count: number }[]
}

/** The wire(s) a feed row is attributable to: one wire (inbound rows) or a fan-out breakdown (broadcasts). */
export type WireAttribution =
  | { kind: 'one'; label: string; color: string; family: TransportFamily }
  | { kind: 'many'; parts: { short: string; count: number; color: string; family: TransportFamily }[] }

function wireOf(transport: string | undefined): WireAttribution {
  return {
    kind: 'one',
    label: transportLabel(transport),
    color: transportColor(transport),
    family: transportFamily(transport),
  }
}

function connWire(connId: string, r?: FeedResolver): WireAttribution | undefined {
  const d = r?.conn(connId)
  return d ? wireOf(d.transport) : undefined // no chip when the conn is unknown/already purged
}

/**
 * The wire a feed row is attributable to, or `undefined` when it isn't. Inbound rows
 * (request/response, lifecycle, directed event) resolve to one wire via their connId; a broadcast
 * resolves to its room members' wires. `msg.publish` (topic subs aren't in the descriptor) and
 * `msg.serverRequest`/`serverReply` (the node↔node adapter axis, not a client wire) are intentionally
 * left unattributed.
 */
export function eventWire(event: InspectorEvent, r?: FeedResolver): WireAttribution | undefined {
  switch (event.type) {
    case 'connect':
      return wireOf(event.descriptor.transport)
    case 'disconnect':
    case 'room.add':
    case 'room.remove':
    case 'topic.sub':
    case 'topic.unsub':
    case 'msg.request':
    case 'msg.response':
      return connWire(event.connId, r)
    case 'msg.event':
      return connWire(event.target, r)
    case 'msg.broadcast': {
      const wires = r?.roomWires?.(event.room) ?? []
      return wires.length
        ? {
            kind: 'many',
            parts: wires.map((w) => ({
              short: familyShort(w.family),
              count: w.count,
              color: familyColor(w.family),
              family: w.family,
            })),
          }
        : undefined
    }
    case 'msg.publish':
    case 'msg.serverRequest':
    case 'msg.serverReply':
      return undefined
    // Collection/CRDT client ops resolve to the originating conn's wire; fan-out (change/delete) is unattributed.
    case 'collection.sub':
    case 'collection.unsub':
    case 'collection.write':
    case 'crdt.open':
    case 'crdt.write':
    case 'crdt.close':
      return connWire(event.connId, r)
    case 'collection.change':
    case 'crdt.change':
    case 'crdt.delete':
      return undefined
    case 'env.set':
      return connWire(event.connId, r)
  }
}

/** The connection an event is about: the caller, or the target of a server push. A `toUser` push targets a user id. */
export function eventConnId(event: InspectorEvent): string | undefined {
  if (event.type === 'connect') return event.descriptor.id
  if ('connId' in event) return event.connId
  return 'target' in event ? event.target : undefined
}

/** The display name, else the id: whole when a person could have written it, else its short form. */
function userLabel(userId: string, r?: FeedResolver): string {
  return r?.userName?.(userId) ?? (userId.length > 16 ? shortId(userId) : userId)
}

function connectionLabel(descriptor: ConnDescriptor, r?: FeedResolver): string {
  return descriptor.userId ? userLabel(descriptor.userId, r) : `${descriptor.role} ${shortId(descriptor.id)}`
}

/** Who an event is about, short: the display name, else a short id. Undefined when the event names nobody. */
function eventWho(event: InspectorEvent, r?: FeedResolver): string | undefined {
  if (event.type === 'connect') return connectionLabel(event.descriptor, r)
  if (event.type === 'disconnect' && event.userId) return userLabel(event.userId, r)
  // a write's origin is the writer's principal: a user id, else a connection id, or 'server' for a co-write
  const connId = eventConnId(event) ?? ('origin' in event ? event.origin : undefined)
  if (connId === undefined) return undefined
  const descriptor = r?.conn(connId)
  return descriptor ? connectionLabel(descriptor, r) : userLabel(connId, r)
}

/** `insert messages/m1`, or `3 writes to messages, users`. The ops are what the client sent, valid or not. */
function describeOps(ops: unknown): string {
  const writes = (Array.isArray(ops) ? ops : []) as ({ op?: string; n?: string; id?: string } | null)[]
  if (writes.length === 1) return `${writes[0]?.op} ${writes[0]?.n}/${writes[0]?.id}`
  const collections = new Set(writes.flatMap((write) => write?.n ?? []))
  return writes.length === 0 ? 'no writes' : `${writes.length} writes to ${[...collections].join(', ')}`
}

function describeAction(event: InspectorEvent, r?: FeedResolver): string {
  switch (event.type) {
    case 'connect':
      return `connected to ${event.descriptor.nodeName}`
    case 'disconnect':
      return `disconnected from ${r?.nodeName(event.nodeId) ?? shortId(event.nodeId)}`
    case 'room.add':
      return `joined ${event.room}`
    case 'room.remove':
      return `left ${event.room}`
    case 'topic.sub':
      return `subscribed to ${event.topic}`
    case 'topic.unsub':
      return `unsubscribed from ${event.topic}`
    case 'msg.request':
    case 'msg.response':
    case 'msg.event':
    case 'msg.serverRequest':
    case 'msg.serverReply':
      return event.name
    case 'msg.broadcast':
      return `${event.name} to ${event.room}`
    case 'msg.publish':
      return event.topic
    case 'collection.sub':
    case 'collection.unsub':
      return event.n
    case 'collection.write':
      return describeOps(event.ops)
    case 'collection.change':
      return `${event.op} ${event.n}/${event.id}`
    case 'crdt.open':
    case 'crdt.write':
    case 'crdt.close':
    case 'crdt.change':
    case 'crdt.delete':
      return `${event.n}/${event.id}`
    case 'env.set':
      return 'env updated'
  }
}

export interface EventSummary {
  /** What happened: a method, a room joined, a row changed. */
  action: string
  /** How it went, for events that can fail: the error code, a row count, or `ok`. */
  result?: string
  who?: string
}

export function describeEvent(event: InspectorEvent, r?: FeedResolver): EventSummary {
  const error = eventError(event)
  const success =
    event.type === 'collection.sub' ? `${event.count ?? 0} row${event.count === 1 ? '' : 's'}` : 'ok'
  return {
    action: describeAction(event, r),
    result: error ? error.code : 'ok' in event ? success : undefined,
    who: eventWho(event, r),
  }
}

/** {@link describeEvent} as one line, for tooltips and exports. */
export function summarizeEvent(event: InspectorEvent, r?: FeedResolver): string {
  const { action, result, who } = describeEvent(event, r)
  return [action, result, who].filter((part) => part !== undefined).join(' · ')
}

/** Everything the text filter looks in: what the row shows, the full ids behind it, and the error message. */
export function eventSearchText(event: InspectorEvent, r?: FeedResolver): string {
  const connId = eventConnId(event)
  return [
    event.type,
    summarizeEvent(event, r),
    connId,
    event.type === 'disconnect' ? event.userId : connId && r?.conn(connId)?.userId,
    'origin' in event ? event.origin : undefined,
    eventError(event)?.message,
  ]
    .join(' ')
    .toLowerCase()
}

/** The page about what an event touched: the contract entry it used, or the row or document it changed. */
export function eventSubject(
  event: InspectorEvent,
  r?: FeedResolver,
): { label: string; text: string; to: RouteTarget } | undefined {
  const connId = eventConnId(event)
  const role = connId === undefined ? undefined : r?.conn(connId)?.role
  // a masked id leads nowhere, and the real one must not end up in the URL
  if ('n' in event && 'id' in event && event.id === MASK)
    return { label: 'Collection', text: event.n, to: routeTo.collection(event.n) }
  switch (event.type) {
    case 'msg.request':
    case 'msg.response':
      return {
        label: 'Contract',
        text: event.name,
        to: routeTo.contractEntry({ name: event.name, direction: 'clientToServer', role }),
      }
    case 'msg.event':
    case 'msg.broadcast':
    case 'msg.serverRequest':
    case 'msg.serverReply':
      return {
        label: 'Contract',
        text: event.name,
        to: routeTo.contractEntry({ name: event.name, direction: 'serverToClient', role }),
      }
    case 'msg.publish':
      return {
        label: 'Contract',
        text: event.topic,
        to: routeTo.contractEntry({ name: event.topic, direction: 'serverToClient' }),
      }
    case 'collection.sub':
    case 'collection.unsub':
    case 'crdt.delete':
      return { label: 'Collection', text: event.n, to: routeTo.collection(event.n) }
    case 'collection.change':
      return event.op === 'delete'
        ? { label: 'Collection', text: event.n, to: routeTo.collection(event.n) }
        : { label: 'Row', text: `${event.n}/${event.id}`, to: routeTo.collection(event.n, event.id) }
    case 'crdt.open':
    case 'crdt.write':
    case 'crdt.close':
    case 'crdt.change':
      return { label: 'Document', text: `${event.n}/${event.id}`, to: routeTo.collection(event.n, event.id) }
    default:
      return undefined
  }
}

const PAYLOAD_LABELS: Partial<Record<InspectorEvent['type'], string>> = {
  'msg.request': 'Input',
  'msg.serverRequest': 'Input',
  'msg.response': 'Output',
  'msg.serverReply': 'Output',
  'collection.sub': 'Query',
  'collection.write': 'Operations',
  'collection.change': 'Row',
  'crdt.open': 'Snapshot',
  'crdt.write': 'Snapshot',
  'env.set': 'Env',
}

/** The value to show for an unfolded event. A failed response carries no output, so it shows its request's input. */
export function eventDetail(
  event: InspectorEvent,
  request?: InspectorEvent,
): { label: string; value: unknown } | undefined {
  if (event.type === 'connect') return { label: 'Connection', value: event.descriptor }
  const payload = eventPayload(event)
  if (isErrorEvent(event) && payload === eventRawError(event)) {
    const input = request && eventPayload(request)
    return input === undefined ? undefined : { label: 'Input', value: input }
  }
  return payload === undefined ? undefined : { label: PAYLOAD_LABELS[event.type] ?? 'Data', value: payload }
}

/** Coarse feed category, for the live-feed filter toggles. */
export type FeedCategory = 'lifecycle' | 'requests' | 'events' | 'collections' | 'env'

export function eventCategory(type: InspectorEvent['type']): FeedCategory {
  if (type === 'env.set') return 'env'
  if (type.startsWith('collection.') || type.startsWith('crdt.')) return 'collections'
  if (type === 'msg.request' || type === 'msg.response' || type === 'msg.serverRequest' || type === 'msg.serverReply')
    return 'requests'
  if (type.startsWith('msg.')) return 'events'
  return 'lifecycle'
}

/** Whether an event represents a failure — a rejected op or non-ok response. Drives feed error escalation. */
export function isErrorEvent(event: InspectorEvent): boolean {
  return 'ok' in event && event.ok === false
}

const eventRawError = (event: InspectorEvent): MessageError | undefined => ('error' in event ? event.error : undefined)

/** Why an event failed, or undefined when it didn't. */
export function eventError(event: InspectorEvent): MessageError | undefined {
  if (!isErrorEvent(event)) return undefined
  return eventRawError(event) ?? { code: 'error', message: 'The server sent no details.' }
}

/**
 * The feed dot color, collapsed to the one-accent doctrine: cyan for the live signal (a new
 * connection + request/response traffic), destructive red for failures (so errors pop out of the
 * stream), muted for everything else. The event-type label alongside carries the finer category.
 */
export function eventColor(event: InspectorEvent): string {
  if (isErrorEvent(event)) return 'bg-destructive'
  if (event.type === 'connect') return 'bg-primary'
  if (eventCategory(event.type) === 'requests') return 'bg-primary'
  return 'bg-muted-foreground'
}

const FLAVOR_COLORS: Record<MessageFlavor, string> = {
  request: 'var(--flavor-request)', // cyan — the request/response signal axis
  serverRequest: 'var(--flavor-request)', // cyan — node↔node request, same axis
  event: 'var(--flavor-event)', // muted slate — server push
  topic: 'var(--flavor-event)', // muted slate — subscribable push
}

export function flavorColor(flavor: MessageFlavor): string {
  return FLAVOR_COLORS[flavor]
}

/** Clock time of an epoch-ms instant, e.g. "9:58:42 PM". */
export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString()
}

/** Compact elapsed time since an epoch-ms instant, e.g. "14m", "2h 3m". */
export function formatDuration(ms: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.floor((now - ms) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  const d = Math.floor(h / 24)
  return `${d}d ${h % 24}h`
}

/** Compact length of a span already measured in ms, e.g. "820ms", "14m". Unlike {@link formatDuration}, which
 * takes an epoch-ms *instant* and reports how long ago it was, this takes the elapsed amount itself. */
export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '--'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

/** A round trip a person waits for: past a second it no longer feels like a response. */
export const SLOW_MS = 1000
/** One payload of a megabyte holds up every other frame on its connection. */
export const LARGE_BYTES = 1024 * 1024

/** Bar fill fraction (0..1) of a value against the in-view max; 0 when max is 0/absent. */
export function barFraction(value: number, max: number): number {
  return max > 0 ? Math.max(0, Math.min(1, value / max)) : 0
}

/** Human byte size, e.g. "512 B", "1.2 KB". Em-dash for events with no payload. */
export function formatBytes(n?: number): string {
  if (n === undefined) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** Correlation key pairing a response/reply with its request, or undefined for unpaired events. */
export function requestKey(event: InspectorEvent): string | undefined {
  switch (event.type) {
    case 'msg.request':
    case 'msg.response':
      return `c:${event.connId}:${event.reqId}`
    case 'msg.serverRequest':
    case 'msg.serverReply':
      return `s:${event.target}:${event.reqId}`
    default:
      return undefined
  }
}

/** The request/serverRequest envelopes in `envs`, keyed for pairing. */
export function requestsIn(envs: Iterable<InspectorEnvelope>): Map<string, InspectorEnvelope> {
  const requests = new Map<string, InspectorEnvelope>()
  for (const en of envs)
    if (en.event.type === 'msg.request' || en.event.type === 'msg.serverRequest') requests.set(requestKey(en.event)!, en)
  return requests
}

/** Round-trip ms for a response/reply envelope, or undefined if its request isn't in `requests`. */
export function latencyOf(en: InspectorEnvelope, requests: ReadonlyMap<string, InspectorEnvelope>): number | undefined {
  if (en.event.type !== 'msg.response' && en.event.type !== 'msg.serverReply') return undefined
  const request = requests.get(requestKey(en.event)!)
  return request && Math.max(0, en.ts - request.ts)
}

/** The wire families a row is attributable to ([] when none — publish/server-axis). */
export function eventWireFamilies(event: InspectorEvent, r?: FeedResolver): TransportFamily[] {
  const w = eventWire(event, r)
  if (!w) return []
  return w.kind === 'one' ? [w.family] : w.parts.map((p) => p.family)
}

/** Every event type, for the grouped type filter. Grouped by `eventCategory` in the UI. */
export const ALL_EVENT_TYPES: InspectorEvent['type'][] = [
  'connect',
  'disconnect',
  'room.add',
  'room.remove',
  'topic.sub',
  'topic.unsub',
  'msg.request',
  'msg.response',
  'msg.event',
  'msg.broadcast',
  'msg.publish',
  'msg.serverRequest',
  'msg.serverReply',
  'collection.sub',
  'collection.unsub',
  'collection.write',
  'collection.change',
  'crdt.open',
  'crdt.write',
  'crdt.close',
  'crdt.change',
  'crdt.delete',
  'env.set',
]

/** The relative trailing-window presets for the time filter (null = All). */
export const TIME_WINDOWS: { label: string; ms: number | null }[] = [
  { label: '15s', ms: 15_000 },
  { label: '1m', ms: 60_000 },
  { label: '5m', ms: 300_000 },
  { label: 'All', ms: null },
]

export const MAX_LATENCY_MS = 600_000 // 10 minutes
const LOG_MAX = Math.log10(MAX_LATENCY_MS)
/**
 * Map a 0..1 slider position to ms on a log scale (so sub-second gets most of the track).
 * Returns an exact value (no rounding) so the position↔ms round-trip is stable — rounding here
 * would collapse the low end (positions 1–30 all → 1ms → back to position 0).
 */
export function latencySliderToMs(pos: number): number {
  return Math.pow(10, pos * LOG_MAX)
}
/** Inverse of {@link latencySliderToMs}: ms to a 0..1 slider position. */
export function latencyMsToSlider(ms: number): number {
  return ms <= 1 ? 0 : Math.min(1, Math.log10(ms) / LOG_MAX)
}
/**
 * Map a dual-thumb slider's 0..1000 positions to a latency filter range, or null (off) when the
 * thumbs span the full track. The single source of truth for "full span = filter disengaged".
 */
export function sliderToLatencyFilter(aPos: number, bPos: number): [number, number] | null {
  if (aPos <= 0 && bPos >= 1000) return null
  return [latencySliderToMs(aPos / 1000), latencySliderToMs(bPos / 1000)]
}

export const MAX_SIZE_BYTES = 10_485_760 // 10 MiB
const LOG_MAX_SIZE = Math.log10(MAX_SIZE_BYTES)
/** Map a 0..1 slider position to bytes on a log scale (payloads cluster small, span orders of magnitude). */
export function sizeSliderToBytes(pos: number): number {
  return Math.pow(10, pos * LOG_MAX_SIZE)
}
/** Inverse of {@link sizeSliderToBytes}: bytes to a 0..1 slider position. */
export function sizeBytesToSlider(bytes: number): number {
  return bytes <= 1 ? 0 : Math.min(1, Math.log10(bytes) / LOG_MAX_SIZE)
}
/** Dual-thumb 0..1000 positions to a size filter range, or null (off) when the thumbs span the track. */
export function sliderToSizeFilter(aPos: number, bPos: number): [number, number] | null {
  if (aPos <= 0 && bPos >= 1000) return null
  return [sizeSliderToBytes(aPos / 1000), sizeSliderToBytes(bPos / 1000)]
}

/**
 * The live-feed filter state. Each multi-select is "selected, empty = all (off)". The three restrict
 * dimensions (`wires`, `latency`, `size`) drop rows lacking that attribute only when they're engaged.
 */
export interface FeedFilters {
  text: string
  /** Only the events of this connection. */
  conn: string | null
  types: Set<string>
  nodes: Set<string>
  wires: Set<TransportFamily>
  windowMs: number | null
  latency: [number, number] | null
  size: [number, number] | null
  /** Show only failures (rejected ops / non-ok responses) — the incident fast-path. */
  errorsOnly: boolean
}

export function emptyFilters(): FeedFilters {
  return { text: '', conn: null, types: new Set(), nodes: new Set(), wires: new Set(), windowMs: null, latency: null, size: null, errorsOnly: false }
}

/** Whether any filter is engaged (drives the Reset affordance + count badge). */
export function filtersActive(f: FeedFilters): boolean {
  return (
    f.text !== '' ||
    f.conn !== null ||
    f.types.size > 0 ||
    f.nodes.size > 0 ||
    f.wires.size > 0 ||
    f.windowMs !== null ||
    f.latency !== null ||
    f.size !== null ||
    f.errorsOnly
  )
}

/**
 * The instant the relative time window is measured back from: wall-clock now while live (so "last
 * 15s" means the last 15 real seconds), or the moment of pause while frozen (so a paused window
 * doesn't drain as real time passes).
 */
export function windowAnchor(paused: boolean, frozenAt: number | null, now: number): number {
  return paused && frozenAt !== null ? frozenAt : now
}

/** Per-row data the predicate needs. The caller may pass getters: each is read only by the filter that needs it. */
export interface RowMatch {
  /** See {@link eventSearchText}. */
  searchText: string
  latency?: number
  families: TransportFamily[]
  nowAnchor: number // see windowAnchor — wall-clock now (live) or freeze time (paused)
}

/** True if an envelope passes every engaged filter (AND across dimensions, OR within a multi-select). */
export function matchesFilters(en: InspectorEnvelope, f: FeedFilters, row: RowMatch): boolean {
  if (f.errorsOnly && !isErrorEvent(en.event)) return false
  if (f.conn !== null && eventConnId(en.event) !== f.conn) return false
  if (f.types.size > 0 && !f.types.has(en.event.type)) return false
  if (f.nodes.size > 0 && !f.nodes.has(en.originNodeId)) return false
  if (f.wires.size > 0) {
    // restrict: no-wire rows drop when the filter is engaged
    if (!row.families.some((fam) => f.wires.has(fam))) return false
  }
  if (f.windowMs !== null && en.ts < row.nowAnchor - f.windowMs) return false
  if (f.latency) {
    const { latency } = row
    if (latency === undefined) return false // restrict: only latency-bearing rows
    if (latency < f.latency[0] || latency > f.latency[1]) return false
  }
  if (f.size) {
    if (en.byteSize === undefined) return false // restrict: only rows with a payload
    if (en.byteSize < f.size[0] || en.byteSize > f.size[1]) return false
  }
  if (f.text && !row.searchText.includes(f.text.toLowerCase())) return false
  return true
}

/** The chip text of a row's wire attribution ("WebSocket", "ws×2 http×1"), or undefined when unattributed. */
export function wireLabel(event: InspectorEvent, r?: FeedResolver): string | undefined {
  const w = eventWire(event, r)
  if (!w) return undefined
  return w.kind === 'one' ? w.label : w.parts.map((p) => `${p.short}×${p.count}`).join(' ')
}

/** One exported feed row: the raw envelope fields plus the derived view columns, so the file is self-contained. */
export interface ExportRecord {
  event: InspectorEvent
  ts: number
  byteSize?: number
  originNodeId: string
  summary: string
  node: string
  latencyMs?: number
  wire?: string
}

export function exportRecord(
  en: InspectorEnvelope,
  summary: string,
  latencyMs: number | undefined,
  r: FeedResolver,
): ExportRecord {
  return { ...en, summary, node: r.nodeName(en.originNodeId), latencyMs, wire: wireLabel(en.event, r) }
}

const csvCell = (v: string): string => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)

/** CSV of the visible columns (RFC-4180 quoting); the payload lands JSON-stringified in the last cell. */
export function exportCsv(records: ExportRecord[]): string {
  const lines = records.map((r) => {
    const payload = eventPayload(r.event)
    return [
      r.event.type,
      r.summary,
      r.node,
      new Date(r.ts).toISOString(),
      r.byteSize?.toString() ?? '',
      r.latencyMs?.toString() ?? '',
      r.wire ?? '',
      payload === undefined ? '' : JSON.stringify(payload),
    ]
      .map(csvCell)
      .join(',')
  })
  return ['type,summary,node,time,size,latency,wire,payload', ...lines].join('\n')
}

/** JSONL: one compact record per line (no wrapper — line formats carry no metadata). */
export function exportJsonl(records: ExportRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n')
}

/** The .json export: records wrapped with provenance — when, which filters produced it, node id→name map. */
export function exportJson(
  records: ExportRecord[],
  meta: { exportedAt: string; filters: FeedFilters; nodes: { nodeId: string; nodeName: string }[] },
): string {
  const f = meta.filters
  return JSON.stringify(
    {
      exportedAt: meta.exportedAt,
      count: records.length,
      filters: {
        text: f.text,
        conn: f.conn,
        types: [...f.types],
        nodes: [...f.nodes],
        wires: [...f.wires],
        windowMs: f.windowMs,
        latency: f.latency,
        size: f.size,
        errorsOnly: f.errorsOnly,
      },
      nodes: meta.nodes,
      events: records,
    },
    null,
    2,
  )
}
