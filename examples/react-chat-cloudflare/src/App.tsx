import { InviteScreen } from '@/components/invite-screen'
import { LoginScreen } from '@/components/login-screen'
import { OrgPicker } from '@/components/org-picker'
import { Splash } from '@/components/splash'
import { Workspace } from '@/components/workspace'
import { authClient } from '@/lib/auth'

/** Three pages, no router: `/` picks an org, `/o/<slug>` is that org's chat, `/invite/<id>` accepts an invitation. */
export function App(): React.JSX.Element {
  const { data: session, isPending } = authClient.useSession()
  if (isPending) return <Splash>Loading…</Splash>
  // The path is left alone, so signing in from an invite link lands back on the invite.
  if (!session) return <LoginScreen />

  const [page, id] = location.pathname.split('/').filter(Boolean)
  if (page === 'o' && id) return <Workspace me={session.user.id} slug={decodeURIComponent(id)} />
  if (page === 'invite' && id) return <InviteScreen invitationId={id} email={session.user.email} />
  return <OrgPicker name={session.user.name} />
}
