import * as React from 'react'
import { formatRoute, mergeParams, parseRoute, type Route, type RouteParamsPatch, type RouteTarget } from '@/lib/navigation'

// pushState and replaceState fire no event, so writes through this module notify the readers themselves
const listeners = new Set<() => void>()

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  window.addEventListener('hashchange', onChange)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('hashchange', onChange)
  }
}

const readHash = (): string => window.location.hash

/** Go to a route. Adds a history entry, or rewrites the current one with `replace`. */
export function navigate(target: RouteTarget, { replace = false }: { replace?: boolean } = {}): void {
  const hash = formatRoute(target)
  if (hash === readHash()) return
  if (replace) window.history.replaceState(null, '', hash)
  else window.history.pushState(null, '', hash)
  for (const listener of listeners) listener()
}

/**
 * Change params of the current view and keep the rest; `undefined` or `''` removes one. Rewrites the current
 * history entry, unless `push` is set (use that for a selection, so Back undoes it).
 */
export function setRouteParams(patch: RouteParamsPatch, { push = false }: { push?: boolean } = {}): void {
  const { view, params } = parseRoute(readHash())
  navigate({ view, params: mergeParams(params, patch) }, { replace: !push })
}

export function useRoute(): Route {
  const hash = React.useSyncExternalStore(subscribe, readHash)
  return React.useMemo(() => parseRoute(hash), [hash])
}

/** An edit that is applied once it settles, because browsers rate-limit history writes. Null while there is none. */
export function useSettledDraft<Draft>(apply: (draft: Draft) => void): [draft: Draft | null, setDraft: (next: Draft) => void] {
  const [draft, setDraft] = React.useState<{ value: Draft } | null>(null)
  const latestApply = React.useRef(apply)
  React.useEffect(() => {
    latestApply.current = apply
  })
  React.useEffect(() => {
    if (draft === null) return
    const timer = setTimeout(() => {
      latestApply.current(draft.value)
      setDraft(null)
    }, 250)
    return () => clearTimeout(timer)
  }, [draft])
  return [draft && draft.value, React.useCallback((value: Draft) => setDraft({ value }), [])]
}

/** A text input bound to a param of the current view. */
export function useTextParam(name: string): [value: string, setValue: (next: string) => void] {
  const { params } = useRoute()
  const [draft, setDraft] = useSettledDraft((text: string) => setRouteParams({ [name]: text }))
  return [draft ?? params[name] ?? '', setDraft]
}
