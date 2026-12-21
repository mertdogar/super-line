import * as React from 'react'
import { KeyRound, RotateCw, Settings, Unplug } from 'lucide-react'
import type { InspectorStatus } from '@/lib/inspector-client'
import { BrandMark } from '@/components/brand-mark'
import { Banner } from '@/components/ui/banner'
import { Button } from '@/components/ui/button'
import { displayEndpoint } from '@/lib/endpoint'
import { formatTime } from '@/lib/events'

/**
 * The first-class content-area state for when nothing has loaded yet — it DIAGNOSES instead of
 * leaving a blank graph: connecting vs. closed vs. connected-but-silent, with the target URL, the likely
 * reason, a Retry, and a hint. The EKG mark breathes/flatlines to match the status.
 */
export function ConnectionState({
  status,
  url,
  authReason,
  onRetry,
  onOpenSettings,
}: {
  status: InspectorStatus
  url: string
  /** The server's explanation for a refused credential, when it sent one. */
  authReason?: string
  onRetry: () => void
  onOpenSettings: () => void
}): React.JSX.Element {
  // `status` is already de-strobed upstream (useInspector holds a failed connect at a steady 'closed'
  // through the silent auto-retries), so this state can render it straight.
  const copy =
    status === 'connecting'
      ? { title: 'Connecting…', detail: 'Reaching the inspector.', hint: null as string | null }
      : status === 'unauthorized'
        ? {
            title: 'Credentials rejected',
            detail: authReason
              ? `The inspector refused this connection: ${authReason}`
              : 'The inspector refused these credentials.',
            hint: 'This server runs inspector({ auth }). Enter the username and password under Settings — auto-retry is off, since retrying the same credentials would only be refused again.',
          }
        : status === 'closed'
          ? {
              title: 'Can’t reach the inspector',
              detail: 'No inspector answered. The server may be down, on another port, or not exposing the inspector.',
              hint: 'Make sure the server mounts inspector() in its plugins, then set the right URL under Settings. Retrying automatically every second.',
            }
          : {
              title: 'Connected · no nodes reporting',
              detail: 'The inspector is reachable, but no super-line node has reported yet.',
              hint: 'Waiting for the first topology heartbeat — this clears as soon as a node checks in.',
            }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 p-8 text-center">
      <BrandMark status={status} className="h-14 w-28" />
      <div role="status" className="space-y-1.5">
        <h2 className="text-base font-semibold">{copy.title}</h2>
        <p className="max-w-md text-sm text-muted-foreground">{copy.detail}</p>
      </div>
      <code className="rounded-md border bg-card/60 px-2.5 py-1 font-mono text-xs text-foreground">
        {displayEndpoint(url)}
      </code>
      {status === 'connecting' ? null : (
        <div className="flex items-center gap-2">
          {status === 'unauthorized' ? null : (
            <Button size="sm" variant="secondary" onClick={onRetry}>
              <RotateCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          )}
          {status === 'open' ? null : (
            <Button size="sm" variant={status === 'unauthorized' ? 'secondary' : 'ghost'} onClick={onOpenSettings}>
              <Settings className="h-3.5 w-3.5" />
              Open Settings
            </Button>
          )}
        </div>
      )}
      {copy.hint ? <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{copy.hint}</p> : null}
    </div>
  )
}

/** The slim notice above data that outlived its connection: {@link ConnectionState} is for when there is none. */
export function DisconnectedBanner({
  status,
  lostAt,
  authReason,
  onRetry,
  onOpenSettings,
}: {
  status: Exclude<InspectorStatus, 'open'>
  lostAt: number | null
  authReason?: string
  onRetry: () => void
  onOpenSettings: () => void
}): React.JSX.Element {
  const kept = lostAt === null ? 'Showing the last data received.' : `Showing data from ${formatTime(lostAt)}.`
  if (status === 'connecting') {
    return (
      <Banner tone="neutral" icon={RotateCw}>
        Reconnecting… <span className="text-muted-foreground">{kept}</span>
      </Banner>
    )
  }
  const refused = status === 'unauthorized'
  return (
    <Banner
      icon={refused ? KeyRound : Unplug}
      actions={
        <>
          {refused ? null : (
            <Button size="xs" variant="ghost" onClick={onRetry}>
              Retry
            </Button>
          )}
          <Button size="xs" variant="ghost" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </>
      }
    >
      <span className="font-medium">
        {refused ? `Credentials rejected${authReason ? `: ${authReason}` : ''}.` : 'Connection lost.'}
      </span>{' '}
      <span className="text-muted-foreground">
        {kept}
        {refused ? '' : ' Retrying every second.'}
      </span>
    </Banner>
  )
}
