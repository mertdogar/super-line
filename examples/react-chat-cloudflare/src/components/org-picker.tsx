import { useState, type FormEvent } from 'react'
import { Splash, SplashCard } from '@/components/splash'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { authClient } from '@/lib/auth'

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

export function OrgPicker({ name: userName }: { name: string }): React.JSX.Element {
  const { data: orgs, isPending } = authClient.useListOrganizations()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const slug = slugOf(name)

  const create = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const { data, error: failure } = await authClient.organization.create({ name: name.trim(), slug })
    if (data) return location.assign(`/o/${data.slug}`)
    setError(failure?.message ?? 'Could not create the organization')
    setBusy(false)
  }

  if (isPending) return <Splash>Loading…</Splash>
  return (
    <SplashCard title={`Welcome, ${userName}`}>
      {orgs && orgs.length > 0 && (
        <ul className="space-y-1">
          {orgs.map((org) => (
            <li key={org.id}>
              <a href={`/o/${org.slug}`} className="block truncate rounded-md border px-3 py-2 font-medium hover:bg-muted">
                {org.name}
              </a>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={create} className="space-y-3">
        <label className="block font-medium" htmlFor="org-name">
          Create an organization
        </label>
        <Input
          id="org-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setError(null)
          }}
          placeholder="e.g. Acme"
        />
        {slug && <p className="text-xs text-muted-foreground">Its address will be /o/{slug}</p>}
        {error && <p className="text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={busy || !slug}>
          {busy ? 'Creating…' : 'Create organization'}
        </Button>
      </form>
      <button type="button" onClick={() => void authClient.signOut()} className="text-muted-foreground hover:text-foreground">
        Sign out
      </button>
    </SplashCard>
  )
}
