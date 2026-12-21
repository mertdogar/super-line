import * as React from 'react'
import type { Highlight } from '@/lib/topology'
import { FAMILY_LABELS, familyColor, type TransportFamily } from '@/lib/transport'
import { useEscapeLayer } from '@/hooks/use-escape-layer'
import { cn } from '@/lib/utils'

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  const headingId = React.useId()
  return (
    <section aria-labelledby={headingId} className="mb-4">
      <h2
        id={headingId}
        className="mb-1.5 truncate px-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        title={title}
      >
        {title}
      </h2>
      {children}
    </section>
  )
}

const Empty = (): React.JSX.Element => <div className="px-2 py-0.5 text-xs text-muted-foreground">none</div>

export function RoomLens({
  roles,
  rooms,
  topics,
  inspectedNodeName,
  transports,
  users,
  selected,
  onSelect,
}: {
  roles: { role: string; count: number }[]
  rooms: string[]
  /** The topics of the inspected node only: a node does not report the other nodes' topics. */
  topics: string[]
  inspectedNodeName?: string
  transports: { family: TransportFamily; count: number }[]
  /** Connected identities — empty (and the section hidden) unless the auth lens is active. */
  users: { userId: string; label: string; named: boolean; count: number }[]
  selected: Highlight | null
  onSelect: (h: Highlight | null) => void
}): React.JSX.Element {
  useEscapeLayer(() => onSelect(null), selected !== null)

  const option = (highlight: Highlight, content: React.ReactNode, count?: number, title?: string): React.JSX.Element => {
    const isSelected = selected?.kind === highlight.kind && selected.value === highlight.value
    return (
      <button
        type="button"
        key={highlight.value}
        aria-pressed={isSelected}
        onClick={() => onSelect(isSelected ? null : highlight)}
        title={title}
        className={cn(
          'flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm',
          isSelected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50',
        )}
      >
        {content}
        {count === undefined ? null : <span className="text-xs tabular-nums text-muted-foreground">{count}</span>}
      </button>
    )
  }

  return (
    <aside aria-label="Highlight" className="w-60 shrink-0 overflow-auto border-l bg-card/30 p-3">
      <p className="mb-3 px-2 text-xs text-muted-foreground">Pick a value to highlight its connections.</p>

      <Section title="Roles">
        {roles.length === 0 ? (
          <Empty />
        ) : (
          roles.map(({ role, count }) =>
            option({ kind: 'role', value: role }, <span className="flex-1 truncate">{role}</span>, count),
          )
        )}
      </Section>

      <Section title="Transports">
        {transports.length === 0 ? (
          <Empty />
        ) : (
          transports.map(({ family, count }) =>
            option(
              { kind: 'transport', value: family },
              <>
                <span className="h-2 w-2 rounded-full" style={{ background: familyColor(family) }} />
                <span className="flex-1 truncate">{FAMILY_LABELS[family]}</span>
              </>,
              count,
            ),
          )
        )}
      </Section>

      {users.length > 0 ? (
        <Section title="Users">
          {users.map(({ userId, label, named, count }) =>
            option(
              { kind: 'user', value: userId },
              <span className={cn('flex-1 truncate', !named && 'font-mono text-xs')}>{label}</span>,
              count,
              userId,
            ),
          )}
        </Section>
      ) : null}

      <Section title="Rooms">
        {rooms.length === 0 ? (
          <Empty />
        ) : (
          rooms.map((room) =>
            option({ kind: 'room', value: room }, <span className="flex-1 truncate">{room}</span>, undefined, room),
          )
        )}
      </Section>

      <Section title={inspectedNodeName ? `Topics on ${inspectedNodeName}` : 'Topics'}>
        {topics.length === 0 ? (
          <Empty />
        ) : (
          topics.map((topic) => (
            <div key={topic} className="truncate px-2 py-0.5 text-sm text-muted-foreground" title={topic}>
              {topic}
            </div>
          ))
        )}
      </Section>
    </aside>
  )
}
