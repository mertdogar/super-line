import { EraserIcon, PencilRulerIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Snippet } from '@/components/snippet'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { type Line, boards, failed } from '@/lib/line'
import { toast } from 'sonner'
import { HEIGHT, STRIPS, WIDTH, fromStrips, toRgba } from '../../designer/src/raster'

declare const __DESIGNER__: boolean

const CODE = `void onFrame(const SuperLineRow& row) {
  if (row.event == SuperLineRowEvent::Ready || row.event == SuperLineRowEvent::Remove) return;
  // Snapshot or Upsert: strip row.id of 8, 800x60 one-bit pixels as base64, for the picture row.data["rev"]
  const char* data = row.data["data"];
}

line.collection("frame").subscribe(onFrame, onRefused);`

export function DisplayCard({ line }: { line: Line }) {
  const live = useMemo(() => line.collection('frame').subscribe(), [line])
  const rows = useSyncExternalStore(
    (changed) => live.subscribe(changed),
    () => live.rows(),
  )
  // A picture is whole when all its strips carry one rev, which is also when a board draws it.
  const strips = useMemo(() => {
    const sorted = [...rows].sort((a, b) => Number(a.id) - Number(b.id))
    return sorted.length === STRIPS && sorted.every((row) => row.rev === sorted[0]!.rev) ? sorted.map((row) => row.data) : undefined
  }, [rows])

  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (strips) canvas.current?.getContext('2d')?.putImageData(new ImageData(toRgba(fromStrips(strips)), WIDTH, HEIGHT), 0, 0)
  }, [strips])

  const clear = () =>
    line.clear().then(({ devices }) => {
      if (devices === 0) toast.success('The picture is cleared. No board is online.')
      else toast.success(`The picture is cleared on ${boards(devices)}.`)
    }, failed)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Display</CardTitle>
        <CardDescription>
          A picture for the e-paper board, drawn in the designer and kept in the <code>frame</code> collection as eight strips. It fills the panel until it is cleared, and a board that restarts gets it again.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {strips ? (
          <canvas ref={canvas} width={WIDTH} height={HEIGHT} aria-label="The picture on the display" className="w-full rounded-md border" />
        ) : (
          <div className="grid aspect-[5/3] place-items-center rounded-md border border-dashed text-sm text-muted-foreground">
            No picture on the display. Boards show the dashboard.
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {__DESIGNER__ ? (
            <Button asChild>
              <a href="/designer/">
                <PencilRulerIcon data-icon="inline-start" />
                Open the designer
              </a>
            </Button>
          ) : (
            <span className="text-sm text-muted-foreground">The designer is not part of this build.</span>
          )}
          <Button variant="outline" disabled={!strips} onClick={clear}>
            <EraserIcon data-icon="inline-start" />
            Clear display
          </Button>
        </div>
        <Snippet code={CODE} />
      </CardContent>
    </Card>
  )
}
