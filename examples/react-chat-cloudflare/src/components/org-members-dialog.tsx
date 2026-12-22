import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Check, Copy, UserMinus, Users } from 'lucide-react'
import { Avatar } from '@/components/avatar'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { authClient, type Org } from '@/lib/auth'

const loadOrg = async (organizationId: string) =>
  (await authClient.organization.getFullOrganization({ query: { organizationId } })).data

type FullOrg = NonNullable<Awaited<ReturnType<typeof loadOrg>>>

/** Who belongs to the org, from D1. Better Auth checks every change again, so a tampered page only gets an error. */
export function OrgMembersDialog({ org, me }: { org: Org; me: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState<FullOrg | null>(null)
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => setFull(await loadOrg(org.id)), [org.id])
  useEffect(() => {
    if (open) void reload()
  }, [open, reload])

  const members = full?.members ?? []
  const isOwner = members.some((member) => member.userId === me && member.role === 'owner')
  const pending = (full?.invitations ?? []).filter((invitation) => invitation.status === 'pending')

  const settle = async (request: Promise<{ error: { message?: string } | null }>) => {
    const { error: failure } = await request
    setError(failure ? (failure.message ?? 'Something went wrong') : null)
    if (!failure) setEmail('')
    await reload()
  }
  const invite = (e: FormEvent) => {
    e.preventDefault()
    void settle(authClient.organization.inviteMember({ email: email.trim(), role: 'member', organizationId: org.id }))
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-sm text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground">
        <Users className="h-4 w-4" /> People &amp; invites
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>People in {org.name}</DialogTitle>
          <DialogDescription>Accounts and memberships are in D1, shared by every organization.</DialogDescription>
        </DialogHeader>

        <ul className="max-h-60 space-y-1 overflow-y-auto">
          {members.map((member) => (
            <li key={member.id} className="flex items-center gap-2 text-sm">
              <Avatar name={member.user.name} size={28} />
              <span className="min-w-0 flex-1 truncate">
                {member.user.name} <span className="text-muted-foreground">{member.user.email}</span>
              </span>
              <span className="text-xs text-muted-foreground">{member.role}</span>
              {isOwner && member.userId !== me && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${member.user.name}`}
                  title="Remove from the organization"
                  onClick={() =>
                    void settle(authClient.organization.removeMember({ memberIdOrEmail: member.id, organizationId: org.id }))
                  }
                >
                  <UserMinus className="h-4 w-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>

        {isOwner && (
          <form onSubmit={invite} className="space-y-2 border-t pt-4">
            <label className="block text-sm font-medium" htmlFor="invite-email">
              Invite someone
            </label>
            <div className="flex gap-2">
              <Input
                id="invite-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="grace@example.com"
              />
              <Button type="submit">Invite</Button>
            </div>
            <p className="text-xs text-muted-foreground">No email is sent. Copy the link below and share it yourself.</p>
          </form>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {isOwner && pending.length > 0 && (
          <ul className="space-y-1">
            {pending.map((invitation) => (
              <InviteLink key={invitation.id} email={invitation.email} url={`${location.origin}/invite/${invitation.id}`} />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}

function InviteLink({ email, url }: { email: string; url: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <li className="flex items-center gap-2 text-sm">
      <span className="w-32 shrink-0 truncate text-muted-foreground" title={email}>
        {email}
      </span>
      <Input readOnly value={url} aria-label={`Invite link for ${email}`} className="h-8 text-xs" onFocus={(e) => e.target.select()} />
      <Button
        size="sm"
        variant="outline"
        aria-label="Copy invite link"
        onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}
      >
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      </Button>
    </li>
  )
}
