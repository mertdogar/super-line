import * as React from 'react'
import { RotateCw } from 'lucide-react'
import type { ConnDescriptor, ConnView, InspectorEnvelope, NodeView } from '@super-line/core'
import type { InspectorClient } from '@/lib/inspector-client'
import { trackConnection, type TrackedConnection } from '@/lib/connections'
import { maskSecrets } from '@/lib/collection-fields'
import { formatDuration } from '@/lib/events'
import { formatFullTimestamp, formatTimestamp } from '@/lib/queue'
import { transportLabel } from '@/lib/transport'
import { DIRECTORY_COLLECTION, shortId, type Directory, type Identity } from '@/lib/identity'
import { routeTo } from '@/lib/navigation'
import { useRoute } from '@/hooks/use-navigation'
import { useNow } from '@/hooks/use-now'
import { useReveal } from '@/hooks/use-reveal'
import { Json } from '@/components/json-view'
import { RouteLink } from '@/components/route-link'
import { SecretNotice } from '@/components/secret-notice'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DetailPanel } from '@/components/detail-panel'

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mt-4">
      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      {children}
    </div>
  )
}

function Time({ ms, now }: { ms: number; now: number }): React.JSX.Element {
  return (
    <time dateTime={new Date(ms).toISOString()} title={formatFullTimestamp(ms)}>
      {formatTimestamp(ms, now)}
    </time>
  )
}

/**
 * The auth directory row behind this connection. Sourced from the directory rather than `ctx`, so it is
 * present for connections on other nodes too — `ctx` is node-local.
 */
function UserSection({ identity, now }: { identity: Identity; now: number }): React.JSX.Element {
  return (
    <Section title="user · auth directory">
      <div className="rounded-md border p-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold">{identity.displayName ?? shortId(identity.userId)}</span>
          {identity.deletedAt ? (
            <span className="rounded border border-destructive/40 px-1.5 py-0.5 text-destructive">
              deactivated <Time ms={identity.deletedAt} now={now} />
            </span>
          ) : null}
        </div>
        <RouteLink
          to={routeTo.collection(DIRECTORY_COLLECTION, identity.userId)}
          title="Open the row in Collections"
          className="mt-1 inline-block font-mono wrap-anywhere"
        >
          {identity.userId}
        </RouteLink>
        {identity.roles?.length ? (
          <div className="mt-2 flex flex-wrap gap-1">
            {identity.roles.map((role) => (
              <Badge key={role} variant="muted">
                {role}
              </Badge>
            ))}
          </div>
        ) : null}
        {identity.createdAt ? (
          <div className="mt-2 text-muted-foreground">
            created <Time ms={identity.createdAt} now={now} /> · {formatDuration(identity.createdAt, now)} ago
          </div>
        ) : null}
      </div>
      {identity.metadata && Object.keys(identity.metadata).length > 0 ? (
        <Section title="metadata">
          <Json data={identity.metadata} className="max-h-72" />
        </Section>
      ) : null}
    </Section>
  )
}

/** ctx, conn.data and conn.env: only the node that holds the connection can read them, once per request. */
function useConnView(
  client: InspectorClient | null,
  connId: string | null,
  isGone: boolean,
): { read: { view: ConnView; at: number } | null; error: string | null; refresh: () => void } {
  const [read, setRead] = React.useState<{ view: ConnView; at: number } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [requests, setRequests] = React.useState(0)

  React.useEffect(() => {
    setRead(null)
    setError(null)
  }, [connId])
  React.useEffect(() => {
    if (!client || !connId || isGone) return
    let live = true
    client.getConn(connId).then(
      (view) => {
        if (!live) return
        setRead({ view, at: Date.now() })
        setError(null)
      },
      (failure: unknown) => {
        if (live) setError(failure instanceof Error ? failure.message : String(failure))
      },
    )
    return () => {
      live = false
    }
  }, [client, connId, isGone, requests])

  return { read, error, refresh: React.useCallback(() => setRequests((count) => count + 1), []) }
}

export function ConnDetail({
  client,
  connId,
  connections,
  feed,
  inspectedNode,
  directory,
  onClose,
}: {
  client: InspectorClient | null
  connId: string | null
  connections: ConnDescriptor[]
  feed: InspectorEnvelope[]
  inspectedNode: NodeView | null
  directory: Directory
  onClose: () => void
}): React.JSX.Element | null {
  const { view: page } = useRoute()
  const now = useNow(15_000)
  const [tracked, setTracked] = React.useState<TrackedConnection | null>(null)
  const latest = connId ? trackConnection(tracked, connId, connections, feed, Date.now()) : null
  if (latest !== tracked) setTracked(latest)

  const dropped = latest?.dropped
  const { read, error, refresh } = useConnView(client, connId, dropped !== undefined)

  const { revealed, toggleRevealed } = useReveal(connId)
  const descriptor = latest?.descriptor ?? read?.view.descriptor
  const identity = descriptor?.userId ? directory.get(descriptor.userId) : undefined
  const raw = React.useMemo(
    () => ({ descriptor, metadata: identity?.metadata, ctx: read?.view.ctx, data: read?.view.data }),
    [descriptor, identity, read],
  )
  const masked = React.useMemo(() => {
    const { descriptor: rawDescriptor, ...content } = raw
    return { descriptor: maskSecrets({ descriptor: rawDescriptor }), content: maskSecrets(content) }
  }, [raw])
  const maskedNames = [...new Set([...masked.descriptor.masked, ...masked.content.masked])]
  const shown = revealed ? raw : ({ ...masked.descriptor.row, ...masked.content.row } as typeof raw)

  if (!connId || !latest) return null

  return (
    <DetailPanel label={`Connection ${shortId(connId)}`} onClose={onClose} placement="sibling">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {identity?.displayName ? <div className="truncate text-sm font-semibold">{identity.displayName}</div> : null}
          <h3 className={identity?.displayName ? 'text-xs text-muted-foreground' : 'text-sm font-semibold'}>
            Connection {shortId(connId)}
          </h3>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      {dropped ? (
        <p role="status" className="mt-2 text-sm text-destructive">
          {dropped.reported ? 'Disconnected at ' : 'No longer listed since '}
          <Time ms={dropped.at} now={now} />.
          {descriptor ? ' This is what was last known about it.' : ''}
        </p>
      ) : null}

      {descriptor ? (
        <p className="mt-1 text-xs text-muted-foreground">
          <RouteLink to={routeTo.topologyNode(descriptor.nodeId)}>{descriptor.nodeName}</RouteLink> · over{' '}
          {transportLabel(descriptor.transport)} · connected <Time ms={descriptor.connectedAt} now={now} />
          {dropped ? null : ` · ${formatDuration(descriptor.connectedAt, now)} ago`}
        </p>
      ) : null}

      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <RouteLink to={routeTo.feedForConnection(connId)}>Show in feed</RouteLink>
        {dropped || !descriptor ? null : page === 'topology' ? (
          <RouteLink to={routeTo.connection(connId)}>Show in Connections</RouteLink>
        ) : (
          <RouteLink to={routeTo.topologyConnection(connId)}>Show in Topology</RouteLink>
        )}
      </p>

      {maskedNames.length > 0 ? (
        <div className="mt-3">
          <SecretNotice
            names={maskedNames}
            note={
              masked.descriptor.masked.length > 0
                ? 'It does not cover the descriptor: leave secrets out of what describeConn returns.'
                : undefined
            }
            revealed={revealed}
            onToggle={toggleRevealed}
          />
        </div>
      ) : null}

      {identity ? <UserSection identity={{ ...identity, metadata: shown.metadata }} now={now} /> : null}
      {descriptor ? (
        <Section title="descriptor">
          <Json data={shown.descriptor} className="max-h-72" />
        </Section>
      ) : null}

      {read?.view.ctxAvailable ? (
        <>
          <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Read from {read.view.descriptor.nodeName} at <Time ms={read.at} now={now} />
            </span>
            {dropped ? null : (
              <Button size="xs" variant="ghost" onClick={refresh}>
                <RotateCw className="h-3 w-3" aria-hidden="true" />
                Read again
              </Button>
            )}
          </div>
          <Section title="ctx">
            <Json data={shown.ctx} className="max-h-72" />
          </Section>
          <Section title="conn.data">
            <Json data={shown.data} className="max-h-72" />
          </Section>
          {read.view.env !== undefined && read.view.env !== null ? (
            <Section title="conn.env · values hidden unless in revealEnvKeys">
              <Json data={read.view.env} className="max-h-72" />
            </Section>
          ) : null}
        </>
      ) : read ? (
        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
          Only {read.view.descriptor.nodeName} can read this connection’s ctx, conn.data and conn.env, and the Control
          Center is connected to {inspectedNode?.nodeName ?? 'another node'}. To see them, enter the address of{' '}
          {read.view.descriptor.nodeName} in <RouteLink to={{ view: 'settings' }}>Settings</RouteLink>.
        </p>
      ) : null}

      {error && !dropped ? (
        !descriptor && error === 'NOT_FOUND' ? (
          <p className="mt-4 text-sm text-muted-foreground">
            No node lists this connection now, so it has probably disconnected.
          </p>
        ) : (
          <div className="mt-4 text-sm">
            <p className="text-destructive">Could not read this connection: {error}</p>
            <Button size="xs" variant="ghost" onClick={refresh} className="mt-1">
              <RotateCw className="h-3 w-3" aria-hidden="true" />
              Try again
            </Button>
          </div>
        )
      ) : null}
      {!read && !error && !dropped ? <p className="mt-4 text-sm text-muted-foreground">Loading…</p> : null}
    </DetailPanel>
  )
}
