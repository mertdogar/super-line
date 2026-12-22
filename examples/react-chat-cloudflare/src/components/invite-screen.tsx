import { useEffect, useState } from 'react'
import { SplashCard, Splash } from '@/components/splash'
import { Button } from '@/components/ui/button'
import { authClient } from '@/lib/auth'

interface Invitation {
  organizationName: string
  organizationSlug: string
  inviterEmail: string
}

export function InviteScreen({ invitationId, email }: { invitationId: string; email: string }): React.JSX.Element {
  const [invitation, setInvitation] = useState<Invitation | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    void authClient.organization.getInvitation({ query: { id: invitationId } }).then(({ data, error: failure }) => {
      if (stale) return
      if (data) setInvitation(data)
      else setError(failure?.message ?? 'This invitation cannot be opened')
    })
    return () => {
      stale = true
    }
  }, [invitationId])

  const accept = async () => {
    const { error: failure } = await authClient.organization.acceptInvitation({ invitationId })
    if (failure) return setError(failure.message ?? 'Could not accept the invitation')
    location.assign(`/o/${invitation!.organizationSlug}`)
  }

  if (error)
    return (
      <SplashCard title="Invitation unavailable">
        <p className="text-destructive">{error}</p>
        <p>
          You are signed in as <b>{email}</b>. An invitation opens only for the address it was made for.
        </p>
        <div className="flex gap-4 text-muted-foreground">
          <button type="button" onClick={() => void authClient.signOut()} className="hover:text-foreground">
            Use another account
          </button>
          <a href="/" className="hover:text-foreground">
            Your organizations
          </a>
        </div>
      </SplashCard>
    )
  if (!invitation) return <Splash>Loading…</Splash>
  return (
    <SplashCard title={`Join ${invitation.organizationName}`}>
      <p>
        {invitation.inviterEmail} invited <b>{email}</b>.
      </p>
      <Button className="w-full" onClick={() => void accept()}>
        Accept invitation
      </Button>
    </SplashCard>
  )
}
