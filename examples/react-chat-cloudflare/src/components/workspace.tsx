import { useState } from 'react'
import { createSuperLineClient } from '@super-line/client'
import { crdtCollectionsClient } from '@super-line/collections-crdt-memory'
import { SuperLineProvider, useSuperLineClient } from '@super-line/react'
import { webSocketClientTransport } from '@super-line/transport-websocket'
import { Shell } from '@/components/shell'
import { Splash, SplashCard } from '@/components/splash'
import { chat } from '@/contract'
import { authClient, type Org } from '@/lib/auth'
import { ChatProvider } from '@/lib/chat'

const socketUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`

export function Workspace({ me, slug }: { me: string; slug: string }): React.JSX.Element {
  const { data: orgs, isPending } = authClient.useListOrganizations()
  const org = orgs?.find((candidate) => candidate.slug === slug)
  if (org) return <OrgChat key={org.id} me={me} org={org} orgs={orgs!} />
  if (isPending || !orgs) return <Splash>Loading…</Splash>
  return <NoAccess />
}

/** One org, one socket: the client dials the Durable Object that is this org, and no other. */
function OrgChat({ me, org, orgs }: { me: string; org: Org; orgs: Org[] }): React.JSX.Element {
  const [refused, setRefused] = useState(false)
  const client = useSuperLineClient(
    () =>
      createSuperLineClient(chat, {
        transport: webSocketClientTransport({ url: socketUrl }),
        role: 'user',
        // The session cookie travels with the upgrade; the org is the only thing the URL has to say.
        params: { org: org.id },
        crdtCollections: crdtCollectionsClient(),
        // The object runs no heartbeat (it would never hibernate). The client pings instead, and Cloudflare
        // answers those pings without waking the object.
        keepalive: 30_000,
        // 4401: signed out, or removed from the org. The client does not retry it.
        onDisconnect: (code) => {
          if (code === 4401) setRefused(true)
        },
      }),
    [org.id, me],
  )
  if (refused) return <NoAccess />
  return (
    <SuperLineProvider client={client}>
      <ChatProvider me={me} orgId={org.id}>
        <Shell org={org} orgs={orgs} />
      </ChatProvider>
    </SuperLineProvider>
  )
}

function NoAccess(): React.JSX.Element {
  return (
    <SplashCard title="No access">
      <p>This organization does not exist, or you are not a member of it.</p>
      <a href="/" className="font-medium underline">
        Your organizations
      </a>
    </SplashCard>
  )
}
