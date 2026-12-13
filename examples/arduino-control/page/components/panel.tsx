import { ChevronDownIcon, LogOutIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BoardsCard } from '@/components/boards-card'
import { DisplayCard } from '@/components/display-card'
import { PushCard } from '@/components/push-card'
import { RequestsCard } from '@/components/requests-card'
import { RowsCard } from '@/components/rows-card'
import { SketchCard } from '@/components/sketch-card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { authClient } from '@/lib/auth-client'
import { type Line, type Status, connect } from '@/lib/line'
import type { Activity, Board } from '../../src/contract'

const KEPT = 200

export function Panel({ user }: { user: { name: string; email: string } }) {
  const [line, setLine] = useState<Line>()
  const [status, setStatus] = useState<Status>('connecting')
  const [boards, setBoards] = useState<Board[]>([])
  const [activity, setActivity] = useState<Activity[]>([])

  useEffect(() => {
    const client = connect(setStatus, () => void authClient.signOut())
    setLine(client)
    return () => client.close()
  }, [])

  // The log is what boards did since this page opened. The board list is asked for again whenever one comes or goes,
  // and whenever this page reconnects.
  useEffect(() => {
    if (!line || status !== 'connected') return
    const refresh = () => void line.boards().then((answer) => setBoards(answer.boards), () => {})
    refresh()
    const sub = line.subscribe('activity', (entry) => {
      setActivity((before) => [entry, ...before].slice(0, KEPT))
      if (entry.kind !== 'request') refresh()
    })
    return () => sub.unsubscribe()
  }, [line, status])

  return (
    <div className="min-h-dvh bg-muted/40">
      <header className="border-b bg-background">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-4">
          <span className="text-lg font-semibold tracking-tight">Arduino Control</span>
          <Badge variant={status === 'connected' ? 'secondary' : 'outline'}>{status}</Badge>
          <Badge variant={boards.length > 0 ? 'default' : 'outline'}>
            {boards.length} board{boards.length === 1 ? '' : 's'} online
          </Badge>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="ml-auto">
                {user.name}
                <ChevronDownIcon data-icon="inline-end" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="font-normal text-muted-foreground">{user.email}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => void authClient.signOut()}>
                  <LogOutIcon />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">
        {line && (
          <Tabs defaultValue="boards">
            <TabsList className="grid w-full grid-cols-6">
              <TabsTrigger value="boards">Boards</TabsTrigger>
              <TabsTrigger value="requests">Requests</TabsTrigger>
              <TabsTrigger value="push">Events & topics</TabsTrigger>
              <TabsTrigger value="rows">Rows</TabsTrigger>
              <TabsTrigger value="display">Display</TabsTrigger>
              <TabsTrigger value="sketch">Sketch</TabsTrigger>
            </TabsList>
            {/* Every tab stays mounted, so its lists outlive a look at another tab. */}
            <TabsContent value="boards" forceMount className="data-[state=inactive]:hidden">
              <BoardsCard line={line} boards={boards} activity={activity} />
            </TabsContent>
            <TabsContent value="requests" forceMount className="data-[state=inactive]:hidden">
              <RequestsCard activity={activity} />
            </TabsContent>
            <TabsContent value="push" forceMount className="data-[state=inactive]:hidden">
              <PushCard line={line} boards={boards} />
            </TabsContent>
            <TabsContent value="rows" forceMount className="data-[state=inactive]:hidden">
              <RowsCard line={line} />
            </TabsContent>
            <TabsContent value="display" forceMount className="data-[state=inactive]:hidden">
              <DisplayCard line={line} />
            </TabsContent>
            <TabsContent value="sketch" forceMount className="data-[state=inactive]:hidden">
              <SketchCard />
            </TabsContent>
          </Tabs>
        )}
      </main>
    </div>
  )
}
