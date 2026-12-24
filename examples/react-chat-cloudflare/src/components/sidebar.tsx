import { useMemo } from 'react'
import { Hash, Lock, LogOut, Plus, Shapes } from 'lucide-react'
import { CreateChannelDialog } from '@/components/create-channel-dialog'
import { OrgMembersDialog } from '@/components/org-members-dialog'
import type { Channel } from '@/contract'
import { authClient, type Org } from '@/lib/auth'
import { useBoards, useMe, useOnline, useUsers } from '@/lib/chat'
import { cn } from '@/lib/utils'

interface SidebarProps {
  org: Org
  orgs: Org[]
  channels: Channel[]
  joined: string[]
  /** The open channel, or null while a board is open. */
  activeId: string | null
  onSelect: (id: string) => void
  activeBoardId: string | null
  onSelectBoard: (id: string) => void
  onCreateBoard: () => void
}

export function Sidebar({ org, orgs, channels, joined, activeId, onSelect, activeBoardId, onSelectBoard, onCreateBoard }: SidebarProps): React.JSX.Element {
  const me = useMe()
  const users = useUsers()
  const online = useOnline()
  const boards = useBoards()
  const joinedSet = useMemo(() => new Set(joined), [joined])
  const onlineUsers = useMemo(
    () =>
      [...online]
        .map((id) => ({ id, name: users.get(id)?.displayName ?? 'unknown' }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [online, users],
  )

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col bg-sidebar text-sidebar-foreground">
      <header className="flex items-center justify-between border-b border-sidebar-border px-4 py-3">
        <OrgSwitcher org={org} orgs={orgs} />
        <button
          type="button"
          onClick={() => void authClient.signOut()}
          title="Sign out"
          aria-label="Sign out"
          className="grid h-7 w-7 place-items-center rounded text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto py-3">
        <div className="mb-1 flex items-center justify-between px-3">
          <span className="text-xs font-semibold uppercase tracking-wide text-sidebar-muted">Channels</span>
          <CreateChannelDialog onCreated={onSelect} />
        </div>
        <nav className="space-y-0.5 px-2">
          {channels.map((c) => (
            <ChannelRow key={c.id} channel={c} joined={joinedSet.has(c.id)} active={c.id === activeId} onSelect={onSelect} />
          ))}
        </nav>

        <div className="mt-5 mb-1 flex items-center justify-between px-3">
          <span className="text-xs font-semibold uppercase tracking-wide text-sidebar-muted">Boards</span>
          <button
            type="button"
            onClick={onCreateBoard}
            title="New board"
            aria-label="New board"
            className="grid h-5 w-5 place-items-center rounded text-sidebar-muted hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
        <nav aria-label="Boards" className="space-y-0.5 px-2">
          {boards.map((board) => (
            <button
              key={board.id}
              type="button"
              onClick={() => onSelectBoard(board.id)}
              className={cn(
                'flex w-full items-center gap-2 rounded px-2 py-1 text-[15px]',
                board.id === activeBoardId ? 'bg-sidebar-active text-sidebar-active-foreground' : 'text-sidebar-muted hover:bg-sidebar-accent',
              )}
            >
              <Shapes className="h-4 w-4 shrink-0 opacity-70" />
              <span className="flex-1 truncate text-left">{board.title}</span>
            </button>
          ))}
        </nav>
      </div>

      <div className="border-t border-sidebar-border px-3 py-3">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-sidebar-muted">
          Online — {onlineUsers.length}
        </div>
        <ul className="space-y-1.5">
          {onlineUsers.map((u) => (
            <li key={u.id} className="flex items-center gap-2 text-sm">
              <span className="h-2 w-2 rounded-full bg-online shadow-[0_0_0_2px_var(--sidebar)]" />
              <span className={cn('truncate', u.id === me ? 'font-semibold' : 'text-sidebar-muted')}>
                {u.name}
                {u.id === me && ' (you)'}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-sidebar-border p-2">
        <OrgMembersDialog org={org} me={me} />
      </div>
    </aside>
  )
}

/** Switching orgs loads the other org's page: a different Durable Object, so a different connection. */
function OrgSwitcher({ org, orgs }: { org: Org; orgs: Org[] }): React.JSX.Element {
  return (
    <select
      aria-label="Organization"
      value={`/o/${org.slug}`}
      onChange={(e) => location.assign(e.target.value)}
      className="min-w-0 flex-1 truncate rounded bg-sidebar text-lg font-bold focus:outline-none focus:ring-2 focus:ring-ring"
    >
      {orgs.map((candidate) => (
        <option key={candidate.id} value={`/o/${candidate.slug}`}>
          {candidate.name}
        </option>
      ))}
      <option value="/">Create or pick another…</option>
    </select>
  )
}

function ChannelRow({
  channel,
  joined,
  active,
  onSelect,
}: {
  channel: Channel
  joined: boolean
  active: boolean
  onSelect: (id: string) => void
}): React.JSX.Element {
  // private channels only ever appear here once you're a member, so a Lock icon means "private + joined"
  const Icon = channel.visibility === 'private' ? Lock : Hash

  return (
    <button
      type="button"
      onClick={() => onSelect(channel.id)}
      title={joined ? undefined : `Join #${channel.name} to see the conversation`}
      className={cn(
        'flex w-full items-center gap-2 rounded px-2 py-1 text-[15px]',
        active
          ? 'bg-sidebar-active text-sidebar-active-foreground'
          : !joined
            ? 'text-sidebar-muted/70 hover:bg-sidebar-accent'
            : 'text-sidebar-muted hover:bg-sidebar-accent',
      )}
    >
      <Icon className="h-4 w-4 shrink-0 opacity-70" />
      <span className="flex-1 truncate text-left">{channel.name}</span>
    </button>
  )
}
