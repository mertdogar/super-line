import * as React from 'react'
import type { ConnDescriptor, NodeStat, NodeView } from '@super-line/core'
import { connLabel, shortId, type Directory } from '@/lib/identity'
import { breakdownLabel } from '@/lib/transport'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DetailPanel } from '@/components/detail-panel'
import { RouteLink } from '@/components/route-link'
import { plural } from '@/lib/utils'

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="mt-4">
      <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      {children}
    </div>
  )
}

function Chips({ items, empty }: { items: string[]; empty: string }): React.JSX.Element {
  if (items.length === 0) return <p className="text-xs text-muted-foreground">{empty}</p>
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((it) => (
        <Badge key={it} variant="muted">
          {it}
        </Badge>
      ))}
    </div>
  )
}

/**
 * Detail panel for a server (node) picked in the topology graph — the node-scoped analog of ConnDetail.
 * Node-local rooms/topics are only available for the inspected node; other nodes show basic stats. The
 * connection list drills back into ConnDetail via `onSelectConn`.
 */
export function NodeDetail({
  nodeId,
  topology,
  node,
  connections,
  directory,
  onClose,
  onSelectConn,
}: {
  nodeId: string | null
  topology: NodeStat[]
  node: NodeView | null
  connections: ConnDescriptor[]
  directory: Directory
  onClose: () => void
  onSelectConn: (id: string) => void
}): React.JSX.Element | null {
  if (!nodeId) return null
  const stat = topology.find((n) => n.nodeId === nodeId)
  const isInspected = node?.nodeId === nodeId
  const conns = connections.filter((c) => c.nodeId === nodeId)
  const name = stat?.nodeName ?? (isInspected ? node?.nodeName : undefined) ?? shortId(nodeId)
  const alive = stat?.alive ?? true
  const breakdown = breakdownLabel(conns)

  return (
    <DetailPanel label={`Node ${shortId(nodeId)}`} onClose={onClose} placement="sibling">
      <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-sm font-semibold">{name}</h3>
              <Badge variant={alive ? 'default' : 'muted'}>{alive ? 'alive' : 'dead'}</Badge>
              {isInspected ? <Badge variant="muted">inspected</Badge> : null}
            </div>
            <div className="mt-0.5 font-mono text-xs text-muted-foreground" title={nodeId}>Node {shortId(nodeId)}</div>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge variant="muted">{plural(stat?.connections ?? conns.length, 'connection')}</Badge>
          {breakdown ? <Badge variant="muted">{breakdown}</Badge> : null}
        </div>

        {isInspected ? (
          <>
            <Section title={`rooms on ${name}`}>
              <Chips items={node?.rooms ?? []} empty="no rooms on this node" />
            </Section>
            <Section title={`topics on ${name}`}>
              <Chips items={node?.topics ?? []} empty="no topics on this node" />
            </Section>
          </>
        ) : (
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Only {name} can list its rooms and topics, and the Control Center is connected to{' '}
            {node?.nodeName ?? 'another node'}. To see them, enter the address of {name} in{' '}
            <RouteLink to={{ view: 'settings' }}>Settings</RouteLink>.
          </p>
        )}

        <Section title={`connections · ${conns.length}`}>
          {conns.length === 0 ? (
            <p className="text-xs text-muted-foreground">no connections on this node</p>
          ) : (
            <div className="flex flex-col gap-1">
              {conns.map((c) => {
                const { title, subtitle } = connLabel({ id: c.id, role: c.role, userId: c.userId }, directory)
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onSelectConn(c.id)}
                    title={c.id}
                    className="rounded-md border px-3 py-2 text-left transition-colors hover:bg-accent/50"
                  >
                    <span className="block truncate text-sm font-medium">{title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
                  </button>
                )
              })}
            </div>
          )}
        </Section>
    </DetailPanel>
  )
}
