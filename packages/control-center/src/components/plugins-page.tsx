import * as React from 'react'
import type { InspectedContract, InspectedPlugin } from '@super-line/core'
import { RouteLink } from '@/components/route-link'
import { useRoute } from '@/hooks/use-navigation'
import { DIRECTION_LABELS, SHARED_ROLE } from '@/lib/contract-entries'
import { formatList, routeTo, type RouteTarget } from '@/lib/navigation'
import { contributionCounts, contributionGroups, pluginHalves } from '@/lib/plugins'
import { cn, plural } from '@/lib/utils'

function NameLinks({
  title,
  names,
  routeFor,
}: {
  title: string
  names: string[]
  routeFor: (name: string) => RouteTarget
}): React.JSX.Element | null {
  if (names.length === 0) return null
  return (
    <>
      <dt className="text-muted-foreground">{title}</dt>
      <dd className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
        {names.map((name) => (
          <RouteLink key={name} to={routeFor(name)} className="break-all font-mono">
            {name}
          </RouteLink>
        ))}
      </dd>
    </>
  )
}

function PluginSection({ plugin, focused }: { plugin: InspectedPlugin; focused: boolean }): React.JSX.Element {
  const { collections, messages } = contributionCounts(plugin)
  const halves = pluginHalves(plugin)
  const sectionRef = React.useRef<HTMLElement>(null)
  React.useLayoutEffect(() => {
    if (focused) sectionRef.current?.scrollIntoView({ block: 'nearest' })
  }, [focused])
  return (
    <section
      ref={sectionRef}
      aria-label={`Plugin ${plugin.name}`}
      aria-current={focused ? 'true' : undefined}
      className={cn('border-b p-4 first:rounded-t-md last:rounded-b-md last:border-0', focused && 'bg-card')}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 text-xs text-muted-foreground">
        <h2 className="font-mono text-sm font-semibold text-foreground">{plugin.name}</h2>
        {halves === 'runtime-only' ? <span>runtime only, adds nothing to the contract</span> : null}
        {halves === 'contract-only' ? <span className="text-destructive">contract only</span> : null}
        {halves !== 'runtime-only' ? (
          <span className="ml-auto">
            {plural(collections, 'collection')}
            {messages > 0 ? (
              <>
                {' · '}
                <RouteLink to={{ view: 'contract', params: { plugins: formatList([plugin.name]) } }}>
                  {messages} contract {messages === 1 ? 'entry' : 'entries'}
                </RouteLink>
              </>
            ) : null}
          </span>
        ) : null}
      </div>
      {halves === 'contract-only' ? (
        <p className="mt-2 text-xs text-destructive">
          The contract includes this plugin, but no server plugin named{' '}
          <span className="font-mono">{plugin.name}</span> is registered. Its requests fail with{' '}
          <span className="font-mono">NOT_FOUND</span>.
        </p>
      ) : null}
      {plugin.contract ? (
        <dl className="mt-3 grid grid-cols-[11rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
          <NameLinks title="collections" names={plugin.contract.collections} routeFor={(name) => routeTo.collection(name)} />
          {contributionGroups(plugin).map(({ role, direction, names }) => (
            <NameLinks
              key={`${role ?? ''} ${direction}`}
              title={`${role ?? SHARED_ROLE}, ${DIRECTION_LABELS[direction]}`}
              names={names}
              routeFor={(name) => routeTo.contractEntry({ name, direction, role })}
            />
          ))}
        </dl>
      ) : null}
    </section>
  )
}

/**
 * What this server is composed of (ADR-0016): every plugin, with its two independent halves — the runtime
 * registration and the contract fragment. A plugin present in one half only is the interesting case.
 */
export function PluginsPage({ contract }: { contract: InspectedContract | null }): React.JSX.Element {
  const { params } = useRoute()
  const plugins = contract?.plugins
  if (!plugins) {
    return (
      <p className="text-sm text-muted-foreground">
        This node does not report its plugins. It runs an older version of the inspector plugin.
      </p>
    )
  }
  if (plugins.length === 0) return <p className="text-sm text-muted-foreground">No plugins registered.</p>
  return (
    <div className="max-w-5xl rounded-md border">
      {plugins.map((plugin) => (
        <PluginSection key={plugin.name} plugin={plugin} focused={plugin.name === params.plugin} />
      ))}
    </div>
  )
}
