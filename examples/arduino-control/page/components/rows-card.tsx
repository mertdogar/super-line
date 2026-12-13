import { PlusIcon, Trash2Icon } from 'lucide-react'
import { type FormEvent, useMemo, useSyncExternalStore } from 'react'
import { Snippet } from '@/components/snippet'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { type Line, failed } from '@/lib/line'

const CODE = `void onRow(const SuperLineRow& row) {
  if (row.event == SuperLineRowEvent::Ready) return Serial.println("ready");
  if (row.event == SuperLineRowEvent::Remove) return Serial.printf("remove %s\\n", row.id);
  Serial.printf("%s = %d\\n", row.id, row.data["value"].as<int>());  // Snapshot or Upsert
}

line.collection("readings").where("room", "lab").limit(20).subscribe(onRow, onRefused);`

export function RowsCard({ line }: { line: Line }) {
  const live = useMemo(() => line.collection('readings').subscribe(), [line])
  const rows = useSyncExternalStore(
    (changed) => live.subscribe(changed),
    () => live.rows(),
  )

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = Number(form.get('value'))
    if (Number.isNaN(value)) return
    line.setReading({ id: String(form.get('id')).trim(), room: String(form.get('room')).trim(), value }).catch(failed)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Rows</CardTitle>
        <CardDescription>
          The <code>readings</code> collection, live. A board subscribed to it gets a snapshot, then every change made here. The example sketch watches the room <code>lab</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form onSubmit={add} className="flex flex-wrap gap-2">
          <Input name="id" aria-label="Id" placeholder="id" maxLength={32} required className="w-32" />
          <Input name="room" aria-label="Room" placeholder="room" defaultValue="lab" maxLength={32} className="w-32" />
          <Input name="value" aria-label="Value" placeholder="value" type="number" step="any" required className="w-28" />
          <Button type="submit">
            <PlusIcon data-icon="inline-start" />
            Set row
          </Button>
        </form>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-2 font-medium">id</th>
              <th className="py-2 font-medium">room</th>
              <th className="py-2 text-right font-medium">value</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b last:border-0">
                <td className="py-2 font-mono">{row.id}</td>
                <td className="py-2">{row.room}</td>
                <td className="py-2 text-right tabular-nums">{row.value}</td>
                <td className="text-right">
                  <Button variant="ghost" size="sm" aria-label={`Delete ${row.id}`} onClick={() => line.removeReading({ id: row.id }).catch(failed)}>
                    <Trash2Icon />
                  </Button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="py-6 text-center text-muted-foreground">
                  No rows yet. Set one here, or let a board write one.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <Snippet code={CODE} />
      </CardContent>
    </Card>
  )
}
