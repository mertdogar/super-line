import * as React from 'react'
import type { InspectorStatus } from '@/lib/inspector-client'
import type { InspectorCredentials } from '@/hooks/use-inspector'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusDot } from '@/components/status-dot'
import { displayEndpoint, endpointProblem, isSameEndpoint } from '@/lib/endpoint'
import { forgetCredentials, recentEndpoints, savedCredentials } from '@/lib/saved-connection'
import { chooseTheme, currentTheme, THEME_CHOICES } from '@/lib/theme'
import { cn } from '@/lib/utils'

const FIELD = 'h-9 w-full rounded-md border bg-background px-3 text-sm'
const LABEL = 'text-xs font-medium uppercase tracking-wide text-muted-foreground'

type Connect = (url: string, credentials: InspectorCredentials, remember: boolean) => void

function RecentEndpoints({ url, onConnect }: { url: string; onConnect: Connect }): React.JSX.Element | null {
  const others = recentEndpoints().filter((recent) => !isSameEndpoint(recent, url))
  if (others.length === 0) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent endpoints</CardTitle>
        <p className="text-xs text-muted-foreground">Select one to connect to it.</p>
      </CardHeader>
      <CardContent className="p-2">
        <ul>
          {others.map((recent) => (
            <li key={recent}>
              <button
                type="button"
                onClick={() => {
                  const credentials = savedCredentials(recent)
                  onConnect(recent, credentials, credentials.password !== '')
                }}
                className="w-full truncate rounded-md px-2 py-1.5 text-left font-mono text-xs hover:bg-accent"
              >
                {displayEndpoint(recent)}
              </button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function Appearance(): React.JSX.Element {
  const [theme, setTheme] = React.useState(currentTheme)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Appearance</CardTitle>
        <p className="text-xs text-muted-foreground">System follows your operating system. Saved to this browser.</p>
      </CardHeader>
      <CardContent>
        <fieldset className="flex items-center gap-4 text-sm">
          <legend className={cn(LABEL, 'mb-2')}>Theme</legend>
          {THEME_CHOICES.map((choice) => (
            <label key={choice.value} className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="cc-theme"
                value={choice.value}
                checked={theme === choice.value}
                onChange={() => {
                  chooseTheme(choice.value)
                  setTheme(choice.value)
                }}
                className="accent-primary"
              />
              {choice.label}
            </label>
          ))}
        </fieldset>
      </CardContent>
    </Card>
  )
}

/** What was typed since the last connect. A field left alone shows what is in use or saved for the URL above it. */
interface Edits {
  url?: string
  user?: string
  password?: string
  remember?: boolean
}

export function SettingsPage({
  url,
  credentials,
  status,
  authReason,
  onConnect,
}: {
  url: string
  credentials: InspectorCredentials
  status: InspectorStatus
  authReason?: string
  onConnect: Connect
}): React.JSX.Element {
  const [edits, setEdits] = React.useState<Edits>({})
  const edit = (changed: Edits): void => setEdits((previous) => ({ ...previous, ...changed }))
  const [urlChecked, setUrlChecked] = React.useState(false)
  const urlInput = React.useRef<HTMLInputElement>(null)

  const draftUrl = (edits.url ?? url).trim()
  const saved = savedCredentials(draftUrl)
  const known = isSameEndpoint(draftUrl, url) ? credentials : saved
  const user = edits.user ?? known.user
  const password = edits.password ?? known.password
  const remember = edits.remember ?? saved.password !== ''
  const dirty =
    draftUrl !== url ||
    user !== credentials.user ||
    password !== credentials.password ||
    (remember && password !== saved.password)
  const problem = endpointProblem(draftUrl)
  const shownProblem = urlChecked || draftUrl === url ? problem : undefined

  const connect: Connect = (...target) => {
    setEdits({})
    setUrlChecked(false)
    onConnect(...target)
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Inspector connection</CardTitle>
          <p className="text-xs text-muted-foreground">
            The WebSocket endpoint of a super-line server with the <code>inspector()</code> plugin mounted. Saved
            to this browser and reused next time.
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              setUrlChecked(true)
              if (problem) urlInput.current?.focus()
              else connect(draftUrl, { user: user.trim(), password }, remember)
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label className={LABEL} htmlFor="cc-url">
                URL
              </label>
              <input
                ref={urlInput}
                id="cc-url"
                value={edits.url ?? url}
                onChange={(event) => edit({ url: event.target.value })}
                onBlur={() => setUrlChecked(true)}
                placeholder="ws://localhost:3000"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={shownProblem !== undefined}
                aria-describedby="cc-url-problem"
                className={FIELD}
              />
              <p id="cc-url-problem" role="alert" className="min-h-4 text-xs text-destructive">
                {shownProblem}
              </p>
            </div>
            <fieldset className="flex flex-col gap-3">
              <legend className="mb-3 text-xs text-muted-foreground">
                Only for a server running <code>inspector(&#123; auth &#125;)</code>. Leave both blank otherwise.
              </legend>
              <div className="flex gap-2">
                <div className="flex flex-1 flex-col gap-1.5">
                  <label className={LABEL} htmlFor="cc-user">
                    Username
                  </label>
                  <input
                    id="cc-user"
                    value={user}
                    onChange={(event) => edit({ user: event.target.value })}
                    placeholder="admin"
                    autoComplete="username"
                    className={FIELD}
                  />
                </div>
                <div className="flex flex-1 flex-col gap-1.5">
                  <label className={LABEL} htmlFor="cc-password">
                    Password
                  </label>
                  <input
                    id="cc-password"
                    type="password"
                    value={password}
                    onChange={(event) => edit({ password: event.target.value })}
                    autoComplete="current-password"
                    className={FIELD}
                  />
                </div>
              </div>
              <div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(event) => {
                      if (!event.target.checked) forgetCredentials(draftUrl)
                      edit({ remember: event.target.checked })
                    }}
                    aria-describedby="cc-remember-note"
                    className="accent-primary"
                  />
                  Remember password
                </label>
                <p id="cc-remember-note" className="mt-1 text-xs text-muted-foreground">
                  Saves the username and password in this browser, unencrypted, for this endpoint only. Remembering
                  another endpoint replaces them. When off, they are forgotten when you reload or change the endpoint.
                </p>
              </div>
            </fieldset>
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" variant={dirty ? 'default' : 'secondary'}>
                {dirty ? 'Connect' : 'Reconnect'}
              </Button>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>Status</span>
                <StatusDot status={status} />
              </div>
            </div>
          </form>
          {status === 'unauthorized' ? (
            <p role="alert" className="text-xs text-destructive">
              {authReason ? `Rejected: ${authReason}` : 'The server rejected these credentials.'}
            </p>
          ) : null}
        </CardContent>
      </Card>
      <RecentEndpoints url={url} onConnect={connect} />
      <Appearance />
    </div>
  )
}
