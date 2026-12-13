import { CpuIcon, KeyRoundIcon, PlusIcon, Trash2Icon, UnplugIcon } from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Snippet } from '@/components/snippet'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { authClient } from '@/lib/auth-client'
import { type Line, boards as count, clock, failed } from '@/lib/line'
import type { Activity, Board } from '../../src/contract'

interface Key {
  id: string
  name: string | null
  start: string | null
  createdAt: Date
}

const CODE = `line.role("device");
line.apiKey(SUPERLINE_API_KEY);
line.msgpack();  // MessagePack frames; leave it out for JSON
line.begin(SUPERLINE_HOST, SUPERLINE_PORT, "/ws");`

export function BoardsCard({ line, boards, activity }: { line: Line; boards: Board[]; activity: Activity[] }) {
  const [keys, setKeys] = useState<Key[]>([])
  const [created, setCreated] = useState('')

  const load = () =>
    void authClient.apiKey.list().then(({ data, error }) => {
      if (error) return failed(new Error(error.message ?? 'could not list the keys'))
      setKeys(data.apiKeys)
    })
  useEffect(load, [])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const { data, error } = await authClient.apiKey.create({ name: String(new FormData(form).get('label')).trim() })
    if (error) return failed(new Error(error.message ?? 'could not create the key'))
    form.reset()
    setCreated(data.key)
    load()
  }

  async function remove(key: Key) {
    const { error } = await authClient.apiKey.delete({ keyId: key.id })
    if (error) return failed(new Error(error.message ?? 'could not delete the key'))
    toast.success(`Deleted the key ${key.name ?? key.id}. A board using it is refused at its next connect.`)
    load()
  }

  const lastReport = (board: Board) => activity.find((entry) => entry.board === board.id && entry.name === 'report')

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Online</CardTitle>
          <CardDescription>Boards connected to this account right now, and what each last reported.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {boards.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CpuIcon />
                </EmptyMedia>
                <EmptyTitle>No board is online</EmptyTitle>
                <EmptyDescription>Create a key below, put it in the sketch from the Sketch tab, and flash a board.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col divide-y">
              {boards.map((board) => {
                const report = lastReport(board)
                return (
                  <li key={board.id} className="flex flex-col gap-1 py-3 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{board.label}</span>
                      <span className="font-mono text-xs text-muted-foreground">{board.id.slice(0, 8)}</span>
                      <Badge variant={board.encoding === 'json' ? 'outline' : 'secondary'}>{board.encoding}</Badge>
                      <span className="ml-auto text-muted-foreground tabular-nums">since {clock(board.connectedAt)}</span>
                    </div>
                    {report ? (
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                        {Object.entries(report.input as Record<string, number>).map(([name, value]) => (
                          <span key={name}>
                            {name} <span className="font-mono text-foreground tabular-nums">{value}</span>
                          </span>
                        ))}
                        <span className="ml-auto tabular-nums">{clock(report.at)}</span>
                      </div>
                    ) : (
                      <span className="text-muted-foreground">No report since this page opened.</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              onClick={() => line.kick().then(({ kicked }) => (kicked === 0 ? toast.warning('No board is online.') : toast.success(`Dropped ${count(kicked)}. They reconnect by themselves.`)), failed)}
            >
              <UnplugIcon data-icon="inline-start" />
              Drop connections
            </Button>
            <p className="text-sm text-muted-foreground">Closes every board's connection, to watch each one reconnect.</p>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Keys</CardTitle>
          <CardDescription>A board connects with an API key. Its label is the board's name on this page.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form onSubmit={create} className="flex gap-2">
            <Input name="label" aria-label="Label" placeholder="Label, such as desk-esp32" maxLength={40} required />
            <Button type="submit">
              <PlusIcon data-icon="inline-start" />
              Create key
            </Button>
          </form>
          {created && <Snippet title="Shown once. Copy it now." code={created} />}
          {keys.length > 0 && (
            <ul className="flex flex-col divide-y">
              {keys.map((key) => (
                <li key={key.id} className="flex items-center gap-3 py-2 text-sm">
                  <KeyRoundIcon className="size-4 text-muted-foreground" />
                  <span className="font-medium">{key.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{key.start}…</span>
                  <span className="ml-auto text-muted-foreground">{new Date(key.createdAt).toLocaleDateString()}</span>
                  <Button variant="ghost" size="sm" aria-label={`Delete ${key.name ?? key.id}`} onClick={() => void remove(key)}>
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Snippet code={CODE} />
        </CardContent>
      </Card>
    </div>
  )
}
