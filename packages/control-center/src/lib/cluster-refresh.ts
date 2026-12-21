import type { InspectorEvent } from '@super-line/core'

/** What the shell loads from the inspector. The contract is fixed for the life of a server process. */
export type ClusterPart = 'topology' | 'connections' | 'node' | 'contract'

/** The parts an event makes stale. Message and row traffic changes none of them. */
export function partsChangedBy(event: InspectorEvent): readonly ClusterPart[] {
  switch (event.type) {
    case 'connect':
    case 'disconnect':
      return ['topology', 'connections']
    case 'room.add':
    case 'room.remove':
      return ['connections', 'node']
    case 'topic.sub':
    case 'topic.unsub':
      return ['node']
    default:
      return []
  }
}

/**
 * Coalesces refresh requests: one refresh `settleMs` after the last request, and at least one per
 * `maxWaitMs` during a steady stream. The settle delay is also what makes the result right: a node emits
 * `connect` and `room.add` before it has written them to the presence directory.
 */
export function createRefreshScheduler(options: {
  refresh: (parts: ClusterPart[]) => void
  settleMs?: number
  maxWaitMs?: number
}): { request: (parts: readonly ClusterPart[]) => void; dispose: () => void } {
  const { refresh, settleMs = 250, maxWaitMs = 1000 } = options
  const pending = new Set<ClusterPart>()
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let maxWaitTimer: ReturnType<typeof setTimeout> | undefined

  const dispose = (): void => {
    clearTimeout(settleTimer)
    clearTimeout(maxWaitTimer)
    maxWaitTimer = undefined
    pending.clear()
  }

  return {
    request(parts) {
      if (parts.length === 0) return
      for (const part of parts) pending.add(part)
      clearTimeout(settleTimer)
      settleTimer = setTimeout(() => {
        const settled = [...pending]
        dispose()
        refresh(settled)
      }, settleMs)
      maxWaitTimer ??= setTimeout(() => {
        maxWaitTimer = undefined
        refresh([...pending])
      }, maxWaitMs)
    },
    dispose,
  }
}
