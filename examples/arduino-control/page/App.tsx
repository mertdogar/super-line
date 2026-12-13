import { useState } from 'react'
import { Auth } from '@/components/auth'
import { Panel } from '@/components/panel'
import { Toaster } from '@/components/ui/sonner'
import { Spinner } from '@/components/ui/spinner'
import { authClient } from '@/lib/auth-client'

export function App() {
  const { data: session, isPending } = authClient.useSession()
  // The session is asked for again after every sign-in. Only the first answer may hide the card.
  const [loaded, setLoaded] = useState(false)
  if (!isPending && !loaded) setLoaded(true)

  return (
    <>
      {session ? (
        <Panel user={session.user} />
      ) : loaded ? (
        <Auth />
      ) : (
        <main className="grid min-h-dvh place-items-center">
          <Spinner />
        </main>
      )}
      <Toaster />
    </>
  )
}
