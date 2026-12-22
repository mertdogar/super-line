import * as React from 'react'
import { ChevronRight } from 'lucide-react'
import type { InspectorEvent } from '@super-line/core'
import {
  barFraction,
  describeEvent,
  eventColor,
  eventConnId,
  eventDetail,
  eventError,
  eventSubject,
  eventWire,
  formatBytes,
  LARGE_BYTES,
  SLOW_MS,
  summarizeEvent,
  type FeedResolver,
} from '@/lib/events'
import { formatDuration, formatFullTimestamp, formatTime } from '@/lib/time'
import type { FeedEntry } from '@/lib/feed-buffer'
import { maskEvent, maskEventIds, type CollectionSecrets } from '@/lib/feed-secrets'
import { routeTo } from '@/lib/navigation'
import { Json } from '@/components/json-view'
import { MiniBar } from '@/components/mini-bar'
import { RouteLink } from '@/components/route-link'
import { SecretNotice } from '@/components/secret-notice'
import { RowButton, rowClick } from '@/components/ui/table'
import { cn } from '@/lib/utils'

/** Every event row is exactly this tall, which is what lets the feed render only the rows in view. */
export const ROW_HEIGHT = 32
export const COLUMN_COUNT = 8

function WireLabel({ event, resolver }: { event: InspectorEvent; resolver: FeedResolver }): React.JSX.Element | null {
  const wire = eventWire(event, resolver)
  if (!wire) return null
  const parts =
    wire.kind === 'one'
      ? [{ key: wire.label, color: wire.color, text: wire.label }]
      : wire.parts.map((part) => ({ key: part.short, color: part.color, text: `${part.short}×${part.count}` }))
  return (
    <span className="flex items-center gap-1.5">
      {parts.map((part) => (
        <span key={part.key} className="inline-flex min-w-0 items-center gap-1">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: part.color }} />
          <span className="truncate">{part.text}</span>
        </span>
      ))}
    </span>
  )
}

export function FeedRow({
  entry,
  rowIndex,
  resolver,
  secrets,
  latency,
  maxBytes,
  maxLatency,
  now,
  open,
  tabbable,
  onToggle,
}: {
  entry: FeedEntry
  rowIndex: number
  resolver: FeedResolver
  secrets: CollectionSecrets
  latency?: number
  maxBytes: number
  maxLatency: number
  now: number
  open: boolean
  /** The one row Tab stops at; the arrow keys and j/k move between rows. */
  tabbable: boolean
  onToggle: (id: number) => void
}): React.JSX.Element {
  const { ts, byteSize, originNodeId } = entry.envelope
  const event = maskEventIds(entry.envelope.event, secrets)
  const { action, result, who } = describeEvent(event, resolver)
  const summary = summarizeEvent(event, resolver)
  const failed = eventError(event) !== undefined
  const connId = eventConnId(event)
  const nodeName = resolver.nodeName(originNodeId)
  const toggle = (): void => onToggle(entry.id)

  return (
    <tr
      {...rowClick(toggle)}
      aria-rowindex={rowIndex}
      style={{ height: ROW_HEIGHT }}
      className={cn(
        'cursor-pointer whitespace-nowrap text-xs text-muted-foreground *:border-b *:px-3',
        failed ? 'bg-destructive/10 hover:bg-destructive/15' : 'hover:bg-accent/40',
        open && '*:border-transparent',
      )}
    >
      <td>
        <RowButton
          data-feed-row={entry.id}
          tabIndex={tabbable ? 0 : -1}
          aria-expanded={open}
          aria-label={`${event.type} ${summary}`}
          onClick={toggle}
          className="flex items-center gap-1.5 font-mono"
        >
          <ChevronRight className={cn('h-3 w-3 shrink-0 transition-transform', open && 'rotate-90')} aria-hidden="true" />
          <span className={cn('h-2 w-2 shrink-0 rounded-full', eventColor(event))} />
          {event.type}
        </RowButton>
      </td>
      <td className="truncate font-mono text-foreground" title={summary}>
        {action}
        {result === undefined ? null : (
          <span className={failed ? 'text-destructive' : 'text-muted-foreground'}> · {result}</span>
        )}
      </td>
      <td className="truncate" title={who}>
        {connId !== undefined && resolver.isConnected?.(connId) ? (
          <RouteLink
            to={routeTo.connection(connId)}
            tabIndex={tabbable ? 0 : -1}
            title={`${who}: open connection ${connId}`}
            className="no-underline hover:text-foreground hover:underline focus-visible:-outline-offset-2"
          >
            {who}
          </RouteLink>
        ) : (
          who
        )}
      </td>
      <td className="truncate" title={nodeName}>
        {nodeName}
      </td>
      <td className="tabular-nums" title={formatFullTimestamp(ts)}>
        {formatTime(ts)}
        <span className="@max-6xl:hidden"> · {formatDuration(entry.receivedAt, now)}</span>
      </td>
      <td className="text-right">
        {byteSize === undefined ? (
          '—'
        ) : (
          <MiniBar
            fraction={barFraction(byteSize, maxBytes)}
            label={formatBytes(byteSize)}
            alarm={byteSize >= LARGE_BYTES ? `Large: ${formatBytes(LARGE_BYTES)} or more` : undefined}
          />
        )}
      </td>
      <td className="text-right">
        {latency === undefined ? (
          '—'
        ) : (
          <MiniBar
            fraction={barFraction(latency, maxLatency)}
            label={`${latency} ms`}
            alarm={latency >= SLOW_MS ? `Slow: ${SLOW_MS / 1000} second or more` : undefined}
          />
        )}
      </td>
      <td>
        <WireLabel event={event} resolver={resolver} />
      </td>
    </tr>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-w-0 gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  )
}

export function FeedRowDetail({
  entry,
  request,
  resolver,
  secrets,
  onHeight,
}: {
  entry: FeedEntry
  /** The request this event answers. */
  request?: InspectorEvent
  resolver: FeedResolver
  secrets: CollectionSecrets
  onHeight: (id: number, height: number) => void
}): React.JSX.Element {
  const { event: rawEvent, ts, originNodeId } = entry.envelope
  const rowRef = React.useRef<HTMLTableRowElement>(null)
  React.useLayoutEffect(() => {
    const row = rowRef.current!
    const measure = (): void => onHeight(entry.id, row.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => observer.disconnect()
  }, [entry.id, onHeight])

  const [revealed, setRevealed] = React.useState(false)
  const { event, detail, names } = React.useMemo(() => {
    const masked = maskEvent(rawEvent, secrets, request)
    const maskedRequest = request && eventError(rawEvent) ? maskEvent(request, secrets) : undefined
    return {
      event: masked.event,
      detail: eventDetail(masked.event, maskedRequest?.event),
      names: [...new Set([...masked.masked, ...(maskedRequest?.masked ?? [])])],
    }
  }, [rawEvent, request, secrets])
  const shownDetail = revealed ? eventDetail(rawEvent, request) : detail
  const error = eventError(event)
  const subject = eventSubject(event, resolver)
  const connId = eventConnId(event)
  const { who } = describeEvent(event, resolver)
  return (
    <tr ref={rowRef}>
      <td colSpan={COLUMN_COUNT} className="border-b px-3 pb-3 pl-9">
        <div className="flex flex-col gap-2 text-xs">
          {error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2">
              <span className="font-mono font-medium text-destructive">{error.code}</span>
              <p className="mt-0.5 break-words whitespace-pre-wrap">{error.message}</p>
            </div>
          ) : null}
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            {connId !== undefined ? (
              // a push can target a user, which is every connection they have
              <Fact label={event.type === 'msg.event' && !resolver.conn(connId) ? 'Sent to' : 'Connection'}>
                {who} ·{' '}
                {resolver.isConnected?.(connId) ? (
                  <RouteLink to={routeTo.connection(connId)} className="font-mono">
                    {connId}
                  </RouteLink>
                ) : (
                  <span className="font-mono">{connId}</span>
                )}
              </Fact>
            ) : 'origin' in event && event.origin ? (
              <Fact label="Origin">
                {who === event.origin ? null : `${who} · `}
                <span className="font-mono">{event.origin}</span>
              </Fact>
            ) : null}
            {subject ? (
              <Fact label={subject.label}>
                <RouteLink to={subject.to} className="font-mono">
                  {subject.text}
                </RouteLink>
              </Fact>
            ) : null}
            <Fact label="Node">
              <RouteLink to={routeTo.topologyNode(originNodeId)}>{resolver.nodeName(originNodeId)}</RouteLink>
            </Fact>
            <Fact label="Time">{formatFullTimestamp(ts)}</Fact>
          </dl>
          {names.length > 0 ? (
            <SecretNotice names={names} revealed={revealed} onToggle={() => setRevealed((wasRevealed) => !wasRevealed)} />
          ) : null}
          {shownDetail ? (
            <div>
              <div className="mb-1 text-muted-foreground">{shownDetail.label}</div>
              <Json data={shownDetail.value} className="max-h-60" />
            </div>
          ) : null}
        </div>
      </td>
    </tr>
  )
}
